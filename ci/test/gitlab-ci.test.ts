import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { CI_TEXT, type Env, type Matrix, needName, pipeline, type PipelineJob, repository, runs } from './gitlab-pipeline.ts';

type Source = Readonly<{ name: string; variables: Env }>;
type Instance = Readonly<{ variables: Env; job: PipelineJob }>;

const SOURCES: readonly Source[] = [
    { name: 'merge request', variables: { CI_PIPELINE_SOURCE: 'merge_request_event', CI_DEFAULT_BRANCH: 'main', CI_MERGE_REQUEST_TARGET_BRANCH_NAME: 'main' } },
    { name: 'main push', variables: { CI_PIPELINE_SOURCE: 'push', CI_DEFAULT_BRANCH: 'main', CI_COMMIT_BRANCH: 'main' } },
    { name: 'tag', variables: { CI_PIPELINE_SOURCE: 'push', CI_DEFAULT_BRANCH: 'main', CI_COMMIT_TAG: 'tab-recap-v1.0.0' } },
    { name: 'schedule', variables: { CI_PIPELINE_SOURCE: 'schedule', CI_DEFAULT_BRANCH: 'main', CI_COMMIT_BRANCH: 'main' } },
    { name: 'audit web run', variables: { CI_PIPELINE_SOURCE: 'web', CI_DEFAULT_BRANCH: 'main', CI_COMMIT_BRANCH: 'main', AUDIT_EXEC: '1' } },
];

function sourceNamed(name: string): Source {
    const found = SOURCES.find((source) => source.name === name);
    assert.ok(found !== undefined, name);
    return found;
}

function localJobs(): readonly string[] {
    return [...pipeline().jobs].filter(([, job]) => job.script !== undefined).map(([name]) => name);
}

function jobOf(name: string): PipelineJob {
    const job = pipeline().jobs.get(name);
    assert.ok(job !== undefined, `no job ${name}`);
    return job;
}

function jobsFor(source: Source): readonly string[] {
    return localJobs().filter((name) => runs(jobOf(name), source.variables, []));
}

function combos(matrix: readonly Matrix[]): readonly Env[] {
    return matrix.flatMap((entry) => {
        let acc: readonly Env[] = [{}];
        for (const [key, values] of Object.entries(entry)) {
            acc = acc.flatMap((prefix) => values.map((value) => Object.assign({}, prefix, { [key]: value })));
        }
        return acc;
    });
}

function instances(name: string): readonly Instance[] {
    const job = jobOf(name);
    const { parallel } = job;
    if (typeof parallel === 'number') return Array.from({ length: parallel }, () => ({ variables: {}, job }));
    if (parallel?.matrix !== undefined) return combos(parallel.matrix).map((variables) => ({ variables, job }));
    return [{ variables: {}, job }];
}

function missingNeeds(name: string, source: Source, present: ReadonlySet<string>): readonly string[] {
    return (jobOf(name).needs ?? []).flatMap((need) => {
        if (typeof need !== 'string' && need.optional === true) return [];
        const target = needName(need);
        if (!present.has(target)) return [`${name} needs ${target}, which does not run on a ${source.name}`];
        const offered = new Set(instances(target).map((entry) => JSON.stringify(entry.variables)));
        const wanted = typeof need === 'string' ? [] : combos(need.parallel?.matrix ?? []);
        return wanted.filter((variables) => !offered.has(JSON.stringify(variables))).map((variables) => `${name} needs ${target} ${JSON.stringify(variables)}, which it does not expand to`);
    });
}

test('every needs target exists and runs under each pipeline source', () => {
    const problems = SOURCES.flatMap((source) => {
        const present = new Set(jobsFor(source));
        return [...present].flatMap((name) => missingNeeds(name, source, present));
    });
    assert.deepEqual(problems, []);
});

test('release jobs need every check job that runs on a main push', () => {
    const main = sourceNamed('main push');
    const checks = jobsFor(main).filter((name) => jobOf(name).stage === 'check');
    const releases = jobsFor(main).filter((name) => name.startsWith('release:'));
    assert.ok(releases.length > 0, 'no release:* job runs on a main push');
    for (const release of releases) {
        const needed = new Set((jobOf(release).needs ?? []).map(needName));
        const missing = checks.filter((check) => !needed.has(check));
        assert.deepEqual(missing, [], `${release} does not need ${missing.join(', ')}`);
    }
});

test('each unit prepares its release in a resource group of its own, so the units prepare side by side', () => {
    const prepares = localJobs().filter((name) => name.startsWith('release:prepare'));
    const groups = prepares.flatMap((name) => instances(name).map((entry) => normalised(entry.job.resource_group ?? '', entry.variables)));
    assert.ok(prepares.length >= 2);
    assert.equal(new Set(groups).size, groups.length, `two prepare jobs share a resource group: ${groups.join(', ')}`);
});

test('a dependent prepares only after the ledger has opened its release merge request, so it never reads the open merge requests too early', () => {
    const ordered = (jobOf('release:prepare:dependents').needs ?? []).filter((need) => typeof need !== 'string' && need.job === 'release:prepare');
    assert.deepEqual(
        ordered.flatMap((need) => (typeof need === 'string' ? [] : combos(need.parallel?.matrix ?? []))),
        [{ UNIT_DIR: 'packages/session-ledger' }],
    );
});

function normalised(line: string, variables: Env): string {
    return Object.entries(variables).reduce((text, [key, value]) => text.replaceAll(`"$${key}"`, value).replaceAll(`$${key}`, value), line);
}

function gateKeys(name: string): readonly string[] {
    if (jobOf(name).rules?.every((rule) => rule.if?.includes('$AUDIT_EXEC == "1"') === true) === true) return [];
    return instances(name).flatMap((entry) =>
        (entry.job.script ?? []).filter((line) => /gates\/run\.sh\s+(lint|test)\b|prepare-release\.sh/u.test(line)).map((line) => normalised(line.trim(), entry.variables)),
    );
}

test('one job per test or lint suite, keyed by the gate line it runs, the opt-in audit aside', () => {
    const owners = new Map<string, Set<string>>();
    for (const name of localJobs()) {
        for (const key of gateKeys(name)) owners.set(key, (owners.get(key) ?? new Set<string>()).add(name));
    }
    const duplicated = [...owners].filter(([, names]) => names.size > 1).map(([key, names]) => `${key} in ${[...names].join(', ')}`);
    assert.deepEqual(duplicated, []);
});

test('every check-stage job is interruptible', () => {
    assert.deepEqual(localJobs().filter((name) => jobOf(name).stage === 'check' && jobOf(name).interruptible !== true), []);
});

test('no job or template sets allow_failure, so a skipped or failed job never shows as a warning', () => {
    const { templates, jobs } = pipeline();
    assert.deepEqual([...templates, ...jobs].filter(([, job]) => job.allow_failure !== undefined).map(([name]) => name), []);
});

test('every hidden template is extended or referenced', () => {
    const { templates, jobs } = pipeline();
    const parents = new Set([...templates.values(), ...jobs.values()].flatMap((job) => (job.extends === undefined ? [] : [job.extends].flat())));
    assert.deepEqual([...templates.keys()].filter((name) => !parents.has(name) && !CI_TEXT.includes(`!reference [${name},`)), []);
});

test('a tag pipeline runs only release-notes and release, which need nothing from the check stage', () => {
    assert.deepEqual(jobsFor(sourceNamed('tag')).toSorted(), ['release', 'release-notes']);
    assert.deepEqual(jobOf('release-notes').needs, []);
    assert.deepEqual((jobOf('release').needs ?? []).map(needName), ['release-notes']);
});

test('an audit web run runs the exec audit and no other check job', () => {
    assert.deepEqual(jobsFor(sourceNamed('audit web run')), ['audit:exec']);
    assert.equal(jobsFor(sourceNamed('main push')).includes('audit:exec'), false);
    assert.equal(jobsFor(sourceNamed('merge request')).includes('audit:exec'), false);
});

test('the BUN_IMAGE version equals the engine minimum and every workflow bun-version', () => {
    const image = /^\s*BUN_IMAGE:\s*oven\/bun:(\d+\.\d+\.\d+)/mu.exec(CI_TEXT)?.[1];
    assert.ok(image !== undefined, 'BUN_IMAGE has no version tag');
    const manifest = JSON.parse(readFileSync(join(repository, 'tab-recap', 'package.json'), 'utf8')) as { engines?: { bun?: string } };
    assert.equal(/(\d+\.\d+\.\d+)/u.exec(manifest.engines?.bun ?? '')?.[1], image);
    const workflows = join(repository, '.github', 'workflows');
    const declared = readdirSync(workflows)
        .filter((file) => file.endsWith('.yml'))
        .flatMap((file) => [...readFileSync(join(workflows, file), 'utf8').matchAll(/bun-version:\s*['"]?([\w.]+)/gu)].map((m) => `${file}:${m[1]}`));
    assert.ok(declared.length > 0);
    assert.deepEqual(declared.filter((entry) => !entry.endsWith(`:${image}`)), []);
});

function filesUnder(directory: string): readonly string[] {
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : filesUnder(path);
        return /\.(sh|ts)$/u.test(entry.name) ? [path] : [];
    });
}

test('every job name quoted in ci scripts exists', () => {
    const known = new Set(pipeline().jobs.keys());
    const absentByDesign = new Set(['release:github']);
    const self = join(repository, 'ci', 'test', 'gitlab-ci.test.ts');
    const missing = filesUnder(join(repository, 'ci'))
        .filter((file) => file !== self)
        .flatMap((file) =>
            [...readFileSync(file, 'utf8').matchAll(/["'`]((?:unit|release|audit):(?!:)[\w:.-]+)["'`]/gu)]
                .map((match) => match[1] ?? '')
                .filter((name) => !known.has(name) && !absentByDesign.has(name))
                .map((name) => `${relative(repository, file)}: ${name}`),
        );
    assert.deepEqual(missing, []);
});
