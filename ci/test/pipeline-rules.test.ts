import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { CI_TEXT, type Env, jobsThatRun, needName, pipeline, repository, SCAN_SWITCHES, workflowVariables } from './gitlab-pipeline.ts';

declare const Bun: Readonly<{ YAML: Readonly<{ parse(text: string): unknown }> }>;

const MACOS_ONLY = "${{ matrix.os == 'macos-latest' }}";
const GUARD = 'if [ -f "$UNIT/gates/run.sh" ]; then';

type Step = Readonly<{ run?: string; 'working-directory'?: string; env?: Readonly<Record<string, string>> }>;
type Job = Readonly<{
    'continue-on-error'?: unknown;
    defaults?: Readonly<{ run?: Readonly<{ 'working-directory'?: string }> }>;
    strategy?: Readonly<{ matrix?: Readonly<{ os?: readonly string[]; unit?: readonly string[] }> }>;
    steps?: readonly Step[];
}>;
type Workflow = Readonly<{ jobs?: Readonly<Record<string, Job>> }>;

function workflow(name: string): Workflow {
    const text = readFileSync(join(repository, '.github', 'workflows', name), 'utf8');
    const parsed: unknown = Bun.YAML.parse(text);
    assert.equal(typeof parsed, 'object', `${name} does not parse to a mapping`);
    return parsed as Workflow;
}

function jobsOf(name: string): Readonly<Record<string, Job>> {
    const { jobs } = workflow(name);
    assert.ok(jobs !== undefined, `${name} has no jobs`);
    return jobs;
}

function job(name: string): Job {
    const found = jobsOf('ci.yml')[name];
    assert.ok(found !== undefined, `ci.yml has no job ${name}`);
    return found;
}

function unitsOnDisk(): readonly string[] {
    return ['.', 'packages']
        .filter((parent) => existsSync(join(repository, parent)))
        .flatMap((parent) => readdirSync(join(repository, parent)).map((name) => (parent === '.' ? name : `${parent}/${name}`)))
        .filter((unit) => existsSync(join(repository, unit, 'gates', 'run.sh')))
        .toSorted();
}

function matrixUnits(): readonly string[] {
    return job('check').strategy?.matrix?.unit ?? [];
}

test('both workflow files parse as YAML and have jobs', () => {
    assert.ok(Object.keys(jobsOf('ci.yml')).length > 0);
    assert.ok(Object.keys(jobsOf('release.yml')).length > 0);
});

test('the check job keeps the two operating systems', () => {
    assert.deepEqual(job('check').strategy?.matrix?.os, ['ubuntu-latest', 'macos-latest']);
});

test('every folder that holds gates/run.sh is a unit of the matrix', () => {
    const units = new Set(matrixUnits());
    assert.deepEqual(unitsOnDisk().filter((unit) => !units.has(unit)), []);
});

test('every unit of the matrix is a folder of the repository or is guarded by the gates/run.sh test', () => {
    const guarded = (job('check').steps ?? []).some((step) => step.run?.includes(GUARD) === true && step.env?.['UNIT'] === '${{ matrix.unit }}');
    const absent = matrixUnits().filter((unit) => !existsSync(join(repository, unit)));
    assert.ok(guarded || absent.length === 0, `units without a folder and no guard: ${absent.join(', ')}`);
    assert.ok(guarded, 'the gates step does not test for $UNIT/gates/run.sh before it runs it');
});

test('no job or step of ci.yml runs inside tab-recap: every command starts at the repository root', () => {
    const jobs = Object.entries(jobsOf('ci.yml'));
    const byDefault = jobs.filter(([, entry]) => entry.defaults?.run?.['working-directory'] !== undefined).map(([name]) => name);
    const byStep = jobs.filter(([, entry]) => (entry.steps ?? []).some((step) => step['working-directory'] !== undefined)).map(([name]) => name);
    assert.deepEqual(byDefault, []);
    assert.deepEqual(byStep, []);
});

test('continue-on-error is set for the macOS leg only', () => {
    const marked = Object.entries(jobsOf('ci.yml')).filter(([, entry]) => entry['continue-on-error'] !== undefined);
    assert.deepEqual(marked.map(([name, entry]) => [name, entry['continue-on-error']]), [['check', MACOS_ONLY]]);
});

test('the floor job runs the tab-recap unit only', () => {
    const runs = (job('floor').steps ?? []).flatMap((step) => (step.run === undefined ? [] : [step.run]));
    const gates = runs.filter((run) => run.includes('gates/run.sh'));
    assert.deepEqual(gates, ['bash tab-recap/gates/run.sh lint', 'bash tab-recap/gates/run.sh test']);
});

const UNIT_JOBS: readonly string[] = [
    'unit:root',
    'unit:tab-recap:lint',
    'unit:tab-recap:test',
    'unit:session-ledger',
    'unit:session-ledger-sqlite',
    'unit:recap-view',
    'unit:workplaces-git',
    'unit:desktop',
];
const PACKAGE_JOBS: readonly string[] = ['unit:session-ledger', 'unit:session-ledger-sqlite', 'unit:recap-view', 'unit:workplaces-git'];
const PLUGIN_JOBS: readonly string[] = ['unit:tab-recap:lint', 'unit:tab-recap:test'];
const MERGE_REQUEST: Env = {
    CI_PIPELINE_SOURCE: 'merge_request_event',
    CI_MERGE_REQUEST_SOURCE_BRANCH_NAME: 'track/CI-1-example',
    CI_MERGE_REQUEST_TARGET_BRANCH_NAME: 'main',
    CI_DEFAULT_BRANCH: 'main',
};

const NO_CHECKS = { if: '$CI_COMMIT_TAG || $AUDIT_EXEC == "1" || $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH && $CI_PIPELINE_SOURCE == "push"', when: 'never' };
const MAIN_PUSH: Env = { CI_PIPELINE_SOURCE: 'push', CI_COMMIT_BRANCH: 'main', CI_DEFAULT_BRANCH: 'main' };
const RELEASE_CHAIN: readonly string[] = ['release:prepare', 'release:prepare:dependents', 'release:tag'];
const MERGE_REQUEST_JOBS: readonly string[] = ['merge-request-notes', 'track-scope'];
const CHECKED_JOBS: ReadonlySet<string> = new Set([...UNIT_JOBS, 'install-smoke', 'track-scope', 'merge-request-notes']);

function checked(env: Env, files: readonly string[]): readonly string[] {
    return jobsThatRun(env, files).filter((name) => CHECKED_JOBS.has(name));
}

function sorted(...groups: readonly (readonly string[])[]): readonly string[] {
    return groups.flat().toSorted();
}

test('the pipeline file parses and every stage used is declared', () => {
    const { stages, jobs } = pipeline();
    assert.ok(jobs.size > 0);
    const undeclared = [...jobs].filter(([, entry]) => entry.stage !== undefined && !stages.includes(entry.stage)).map(([name]) => name);
    assert.deepEqual(undeclared, []);
});

test('every unit job has the four rules: never on a tag, an audit run or a main push, all other non-merge-request pipelines, merge requests on the shared root files, then on its paths', () => {
    const { jobs } = pipeline();
    const shared = jobs.get('unit:root')?.rules?.[2];
    assert.ok(shared !== undefined && (shared.changes ?? []).includes('bun.lock'), 'unit:root: the shared root files are missing');
    for (const name of [...UNIT_JOBS, 'unit:claude-code']) {
        const rules = jobs.get(name)?.rules;
        assert.ok(rules !== undefined, `${name} is missing`);
        assert.equal(rules.length, 4, `${name} does not have exactly four rules`);
        assert.deepEqual(rules[0], NO_CHECKS, `${name}: first rule`);
        assert.deepEqual(rules[1], { if: '$CI_PIPELINE_SOURCE != "merge_request_event"' }, `${name}: second rule`);
        assert.deepEqual(rules[2], shared, `${name}: third rule`);
        assert.equal(rules[3]?.if, '$CI_PIPELINE_SOURCE == "merge_request_event"', `${name}: fourth rule`);
        assert.ok((rules[3].changes ?? []).length > 0, `${name}: no paths of its own`);
    }
});

test('the plugin tests run in four shards, and the claude-code unit runs on what the plugin tests used to cover', () => {
    const { jobs } = pipeline();
    assert.equal(jobs.get('unit:tab-recap:test')?.parallel, 4);
    for (const file of ['tab-recap/src/daemon/main.ts', 'desktop/src/contract.ts', 'ci/codemod/moves/ENG-E2b.tsv']) {
        assert.ok(jobsThatRun(MERGE_REQUEST, [file]).includes('unit:claude-code'), file);
    }
});

function matrixOf(name: string): readonly string[] {
    const parallel = pipeline().jobs.get(name)?.parallel;
    return (typeof parallel === 'object' ? parallel.matrix ?? [] : []).flatMap((entry) => entry['UNIT_DIR'] ?? []);
}

test('release:prepare and release:tag are matrices over the plugin and the published units', () => {
    assert.deepEqual(matrixOf('release:prepare'), ['tab-recap', 'packages/session-ledger']);
    assert.deepEqual(matrixOf('release:tag'), ['tab-recap', 'packages/session-ledger', 'packages/session-ledger-sqlite', 'packages/recap-view']);
    const { jobs } = pipeline();
    assert.ok((jobs.get('release:prepare')?.script ?? []).includes('bash ci/prepare-release.sh "$UNIT_DIR"'));
    assert.ok((jobs.get('release:tag')?.script ?? []).includes('PLUGIN_DIR="$UNIT_DIR" bash ci/tag-release.sh'));
});

test('release:prepare:dependents covers the dependents of the core and waits for the core tag job', () => {
    const { jobs } = pipeline();
    assert.deepEqual(matrixOf('release:prepare:dependents'), ['packages/session-ledger-sqlite', 'packages/recap-view']);
    const needs = jobs.get('release:prepare:dependents')?.needs ?? [];
    const tag = needs.find((need) => typeof need !== 'string' && need.job === 'release:tag');
    assert.ok(tag !== undefined && typeof tag !== 'string');
    assert.deepEqual((tag as { parallel?: { matrix?: readonly Record<string, readonly string[]>[] } }).parallel?.matrix, [{ UNIT_DIR: ['packages/session-ledger'] }]);
    const script = jobs.get('release:prepare:dependents')?.script ?? [];
    assert.ok(script.indexOf('git fetch --quiet --tags origin') >= 0 && script.indexOf('git fetch --quiet --tags origin') < script.indexOf('bash ci/prepare-release.sh "$UNIT_DIR"'));
});

test('the old plugin jobs and the package bridge are gone', () => {
    const { jobs } = pipeline();
    for (const name of ['lint', 'test', 'test:floor']) assert.equal(jobs.has(name), false, name);
    assert.equal(existsSync(join(repository, 'tab-recap', 'gates', 'gates.d', '00-packages.sh')), false);
    assert.equal(readFileSync(join(repository, 'tab-recap', 'gates', 'run.sh'), 'utf8').includes('packages/*/gates/run.sh'), false);
});

test('path rules 1: a package README runs that package, the plugin and track-scope', () => {
    assert.deepEqual(
        checked(MERGE_REQUEST, ['packages/recap-view/README.md']),
        sorted(['unit:recap-view'], PLUGIN_JOBS, MERGE_REQUEST_JOBS),
    );
});

test('path rules 2: the ledger source runs the packages, the plugin and the install smoke but not the root', () => {
    assert.deepEqual(
        checked(MERGE_REQUEST, ['packages/session-ledger/src/index.ts']),
        sorted(PACKAGE_JOBS, PLUGIN_JOBS, ['install-smoke'], MERGE_REQUEST_JOBS),
    );
});

test('path rules 3: a plugin source file runs the plugin and the install smoke, whatever the source branch', () => {
    const files = ['tab-recap/src/daemon/main.ts'];
    const wanted = sorted(PLUGIN_JOBS, ['install-smoke'], MERGE_REQUEST_JOBS);
    assert.deepEqual(checked(MERGE_REQUEST, files), wanted);
    assert.deepEqual(checked({ ...MERGE_REQUEST, CI_MERGE_REQUEST_SOURCE_BRANCH_NAME: 'lane/B3-example' }, files), wanted);
});

test('the lane-scope and domain-baseline jobs are gone from the pipeline', () => {
    const jobs = pipeline().jobs;
    assert.equal(jobs.has('lane-scope'), false);
    assert.equal(jobs.has('domain-baseline'), false);
});

test('path rules 4: a root ci file runs the root unit, the plugin lint that exercises the ci scripts, and track-scope', () => {
    assert.deepEqual(checked(MERGE_REQUEST, ['ci/check-track.ts']), sorted(['unit:root', 'unit:tab-recap:lint'], MERGE_REQUEST_JOBS));
});

test('path rules 4b: the eval harness runs the plugin lint, which type-checks it', () => {
    assert.deepEqual(checked(MERGE_REQUEST, ['evals/src/run.ts']), sorted(['unit:tab-recap:lint'], MERGE_REQUEST_JOBS));
});

test('path rules 4c: a gates folder of any unit runs the root unit, which holds the drift test, besides its own unit', () => {
    for (const file of ['packages/recap-view/gates/rules.sh', 'desktop/gates/rules.sh', 'tab-recap/gates/rules.sh', 'packages/session-ledger-sqlite/gates/rules.sh']) {
        assert.ok(checked(MERGE_REQUEST, [file]).includes('unit:root'), file);
    }
});

test('path rules 4d: the sqlite ledger runs its own unit, and .oxlintrc.json runs the root unit', () => {
    assert.ok(checked(MERGE_REQUEST, ['packages/session-ledger-sqlite/src/index.ts']).includes('unit:session-ledger-sqlite'));
    assert.ok(checked(MERGE_REQUEST, ['.oxlintrc.json']).includes('unit:root'));
});

test('path rules 4e: what the release bite reads outside ci/ runs the root unit, which holds the release bite', () => {
    for (const file of ['tab-recap/herdr-plugin.toml', 'tab-recap/ci/check-mr.sh', '.github/workflows/release.yml']) {
        assert.ok(jobsThatRun(MERGE_REQUEST, [file]).includes('unit:root'), file);
    }
});

test('path rules 5: the lockfile runs every unit job and the install smoke', () => {
    assert.deepEqual(checked(MERGE_REQUEST, ['bun.lock']), sorted(UNIT_JOBS, ['install-smoke'], MERGE_REQUEST_JOBS));
});

test('path rules 6: a root README runs no unit job and no install smoke', () => {
    assert.deepEqual(checked(MERGE_REQUEST, ['README.md']), sorted(MERGE_REQUEST_JOBS));
});

test('a main push runs the release chain and nothing else, whatever the commit touched', () => {
    for (const files of [[], ['bun.lock'], ['.gitlab-ci.yml', 'tab-recap/src/daemon/main.ts', 'packages/session-ledger/src/index.ts']]) {
        assert.deepEqual(jobsThatRun(MAIN_PUSH, files), RELEASE_CHAIN, files.join(', '));
    }
});

test('a main push switches off the two scan templates, and no other pipeline does', () => {
    assert.deepEqual(workflowVariables(MAIN_PUSH), { SAST_DISABLED: 'true', SECRET_DETECTION_DISABLED: 'true' });
    for (const env of [MERGE_REQUEST, { ...MAIN_PUSH, CI_PIPELINE_SOURCE: 'schedule' }, { ...MAIN_PUSH, CI_PIPELINE_SOURCE: 'web' }]) {
        assert.deepEqual(workflowVariables(env), {}, env.CI_PIPELINE_SOURCE);
        for (const scan of SCAN_SWITCHES.keys()) assert.ok(jobsThatRun(env, []).includes(scan), `${env.CI_PIPELINE_SOURCE}: ${scan}`);
    }
});

test('a merge request runs no release job', () => {
    for (const files of [[], ['bun.lock'], ['tab-recap/herdr-plugin.toml']]) {
        assert.deepEqual(jobsThatRun(MERGE_REQUEST, files).filter((name) => name.startsWith('release')), [], files.join(', '));
    }
});

test('a tag pipeline runs release-notes and release only', () => {
    assert.deepEqual(jobsThatRun({ CI_PIPELINE_SOURCE: 'push', CI_DEFAULT_BRANCH: 'main', CI_COMMIT_TAG: 'tab-recap-v3.10.0' }, ['bun.lock']), ['release', 'release-notes']);
});

test('the release chain needs no check job: the merge request pipeline tested the tree that lands on main', () => {
    const { jobs } = pipeline();
    assert.deepEqual(jobs.get('release:prepare')?.needs, []);
    assert.deepEqual(jobs.get('release:tag')?.needs, []);
    assert.deepEqual((jobs.get('release:prepare:dependents')?.needs ?? []).map(needName), ['release:tag', 'release:prepare']);
});

test('path rules 7: a schedule and a web run on the default branch still ask for every unit job', () => {
    const everything = sorted(UNIT_JOBS, ['unit:claude-code', 'install-smoke']);
    for (const env of [{ ...MAIN_PUSH, CI_PIPELINE_SOURCE: 'schedule' }, { ...MAIN_PUSH, CI_PIPELINE_SOURCE: 'web' }]) {
        assert.deepEqual(jobsThatRun(env, []).filter((name) => everything.includes(name)), everything, env.CI_PIPELINE_SOURCE);
        assert.equal(jobsThatRun(env, []).some((name) => RELEASE_CHAIN.includes(name)), false, env.CI_PIPELINE_SOURCE);
    }
});

test('release-notes and release run on the plugin tag and on each unit tag, and on no other tag', () => {
    const base: Env = { CI_PIPELINE_SOURCE: 'push', CI_DEFAULT_BRANCH: 'main' };
    for (const tag of ['tab-recap-v3.7.9', 'session-ledger-v0.1.0', 'session-ledger-sqlite-v0.1.0', 'recap-view-v0.1.0']) {
        const running = jobsThatRun({ ...base, CI_COMMIT_TAG: tag }, []);
        assert.ok(running.includes('release-notes') && running.includes('release'), tag);
    }
    for (const tag of ['workplaces-git-v0.1.0', 'agent-sdk-v1.0.0', 'v1.0.0']) {
        const running = jobsThatRun({ ...base, CI_COMMIT_TAG: tag }, []);
        assert.equal(running.includes('release-notes') || running.includes('release'), false, tag);
    }
});

test('release-notes resolves the unit directory from the tag and passes the id and version to the notes', () => {
    const script = pipeline().jobs.get('release-notes')?.script ?? [];
    assert.ok(script.includes('id="${CI_COMMIT_TAG%-v*}"'));
    assert.ok(script.includes('PLUGIN_DIR="$(bash ci/unit-dir.sh "$id")" bash ci/check-release.sh "$CI_COMMIT_TAG"'));
    assert.ok(script.some((line) => line.startsWith('bash ci/release-notes.sh "$id" "${CI_COMMIT_TAG##*-v}"')));
});

test('publish:dry-run runs on merge requests that touch a unit or the pack scripts, and not on a main push', () => {
    assert.equal(jobsThatRun(MAIN_PUSH, []).includes('publish:dry-run'), false);
    for (const file of ['packages/session-ledger/src/index.ts', 'packages/recap-view/package.json', 'packages/session-ledger-sqlite/README.md', 'packages/recap-view/LICENSE', 'ci/pack-unit.ts', 'ci/pack/stage.ts', 'ci/publish-smoke.sh', 'ci/publish-smoke/uses.ts', 'ci/publish-bite.sh', 'ci/units.json', 'bun.lock', 'tsconfig.json']) {
        assert.ok(jobsThatRun(MERGE_REQUEST, [file]).includes('publish:dry-run'), file);
    }
    for (const file of ['README.md', 'tab-recap/src/daemon/main.ts', 'ci/check-mr.sh']) {
        assert.equal(jobsThatRun(MERGE_REQUEST, [file]).includes('publish:dry-run'), false, file);
    }
});

test('publish:dry-run packs the three units in dependency order with --dry-run, then runs the smoke test, and needs nothing', () => {
    const dry = pipeline().jobs.get('publish:dry-run');
    assert.ok(dry !== undefined);
    assert.equal(dry.stage, 'check');
    assert.deepEqual(dry.needs ?? [], []);
    assert.ok(dry.timeout !== undefined);
    const text = (dry.script ?? []).join('\n');
    assert.ok(text.indexOf('bash ci/publish-bite.sh') >= 0);
    assert.ok(text.indexOf('session-ledger session-ledger-sqlite recap-view') > text.indexOf('publish-bite'));
    assert.ok(text.includes('bun ci/pack-unit.ts "packages/$unit" --dry-run --out out/'));
    assert.ok(text.indexOf('bash ci/publish-smoke.sh out/') > text.indexOf('--dry-run'));
});

test('the install smoke runs in a merge request that touches a package.json or the plugin manifest', () => {
    assert.ok(checked(MERGE_REQUEST, ['packages/recap-view/package.json']).includes('install-smoke'));
    assert.ok(checked(MERGE_REQUEST, ['tab-recap/herdr-plugin.toml']).includes('install-smoke'));
});

test('path rules 8: the desktop contract runs the three plugin jobs, which import their contract and testkit', () => {
    for (const file of ['desktop/src/contract.ts']) {
        const running = checked(MERGE_REQUEST, [file]);
        for (const name of PLUGIN_JOBS) assert.ok(running.includes(name), `${file}: ${name}`);
    }
});

test('path rules 9: the conformance pending files run the ledger unit that reads them', () => {
    assert.ok(checked(MERGE_REQUEST, ['tab-recap/test/conformance/pending-1.json']).includes('unit:session-ledger'));
});

test('path rules 10: the codemod move maps run the plugin test and claude-code jobs that read them', () => {
    const running = jobsThatRun(MERGE_REQUEST, ['ci/codemod/moves/ENG-E2b.tsv']);
    assert.ok(running.includes('unit:tab-recap:test'));
    assert.ok(running.includes('unit:claude-code'));
});

const NPM_VALUE_OPTIONS = new Set(['--access', '--tag', '--otp', '--registry', '--workspace', '-w']);

function publishTarget(rest: string): string {
    const words = rest.trim().split(/\s+/u);
    for (let index = 0; index < words.length; index += 1) {
        const word = words[index] ?? '';
        if (NPM_VALUE_OPTIONS.has(word)) {
            index += 1;
        } else if (!word.startsWith('-')) {
            return word.replace(/^(['"])(.*)\1$/u, '$2');
        }
    }
    return '';
}

test('the npm publish target is found past options and quotes', () => {
    assert.equal(publishTarget("'./out/a.tgz' --dry-run"), './out/a.tgz');
    assert.equal(publishTarget('--access public ./out/a.tgz'), './out/a.tgz');
    assert.equal(publishTarget('"./$TGZ" --provenance --access public'), './$TGZ');
    assert.equal(publishTarget('--dry-run out/a.tgz'), 'out/a.tgz');
});

test('every npm publish names its tarball with a ./ path, so npm does not read out/x.tgz as a GitHub owner/repo', () => {
    const files = [join(repository, '.gitlab-ci.yml')];
    const workflows = join(repository, '.github', 'workflows');
    if (existsSync(workflows)) {
        files.push(...readdirSync(workflows).filter((name) => name.endsWith('.yml')).map((name) => join(workflows, name)));
    }
    let seen = 0;
    for (const file of files) {
        for (const match of readFileSync(file, 'utf8').matchAll(/npm publish[ \t]+([^\n;]*)/gu)) {
            seen += 1;
            const target = publishTarget(match[1] ?? '');
            assert.ok(target.startsWith('./'), `${file}: npm publish ${match[1] ?? ''}`);
        }
    }
    assert.ok(seen > 0);
});

test('every image variable names an exact version: no latest and no floating minor', () => {
    const parsed = Bun.YAML.parse(CI_TEXT) as Readonly<{ variables: Readonly<Record<string, string>> }>;
    const images = Object.entries(parsed.variables).filter(([name]) => name.endsWith('_IMAGE'));
    assert.deepEqual(images.map(([name]) => name).toSorted(), ['BUN_IMAGE', 'GLAB_IMAGE', 'NODE_IMAGE']);
    for (const [name, image] of images) {
        assert.match(image, /:v?\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/u, `${name} is ${image}`);
    }
});
