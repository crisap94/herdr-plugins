import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

declare const Bun: Readonly<{ YAML: Readonly<{ parse(text: string): unknown }> }>;

const workflows = join(import.meta.dirname, '..', '..', '.github', 'workflows');

type Step = Readonly<{ uses?: string; run?: string; if?: string }>;
type Job = Readonly<{
    needs?: string;
    environment?: string;
    'timeout-minutes'?: number;
    permissions?: Readonly<Record<string, string>>;
    steps?: readonly Step[];
}>;
type Workflow = Readonly<{
    on: Readonly<{ push?: Readonly<{ tags?: readonly string[] }>; workflow_dispatch?: unknown }>;
    permissions?: Readonly<Record<string, string>>;
    jobs: Readonly<Record<string, Job>>;
}>;

const textOf = (name: string): string => readFileSync(join(workflows, name), 'utf8');
const workflowOf = (name: string): Workflow => Bun.YAML.parse(textOf(name)) as Workflow;
const stepsOf = (job: Job): readonly Step[] => job.steps ?? [];
const commands = (job: Job): string => stepsOf(job).map((step) => step.run ?? '').join('\n');

test('publish.yml starts on the three unit tags only, and by hand', () => {
    const { on } = workflowOf('publish.yml');
    assert.deepEqual(on.push?.tags, ['session-ledger-v*', 'session-ledger-sqlite-v*', 'recap-view-v*']);
    assert.ok(on.workflow_dispatch !== undefined);
});

test('publish.yml reads contents by default and only the publish job holds id-token', () => {
    const wf = workflowOf('publish.yml');
    assert.deepEqual(wf.permissions, { contents: 'read' });
    assert.equal((wf.jobs['pack'] as Job).permissions, undefined);
    assert.deepEqual((wf.jobs['publish'] as Job).permissions, { contents: 'read', 'id-token': 'write' });
});

test('the publish job waits for pack, runs in the npm environment and the pack job has no environment', () => {
    const { jobs } = workflowOf('publish.yml');
    assert.equal((jobs['publish'] as Job).needs, 'pack');
    assert.equal((jobs['publish'] as Job).environment, 'npm');
    assert.equal((jobs['pack'] as Job).environment, undefined);
});

test('a manual run publishes only when dry_run is false', () => {
    const job = workflowOf('publish.yml').jobs['publish'] as Job & { if?: string };
    assert.match(String(job.if), /github\.event_name == 'push' \|\| inputs\.dry_run == false/u);
});

test('every job of both workflows has a timeout', () => {
    for (const name of ['publish.yml', 'release.yml']) {
        for (const [id, job] of Object.entries(workflowOf(name).jobs)) {
            assert.equal(typeof job['timeout-minutes'], 'number', `${name} ${id}`);
        }
    }
});

test('every action of publish.yml and release.yml is pinned to a full commit sha', () => {
    const steps = ['publish.yml', 'release.yml'].flatMap((name) =>
        Object.values(workflowOf(name).jobs).flatMap((job) => stepsOf(job).map((step) => `${name}: ${step.uses ?? ''}`)),
    );
    for (const use of steps.filter((entry) => !entry.endsWith(': '))) assert.match(use, /@[0-9a-f]{40}$/u, use);
});

test('publish.yml holds no npm token and pins npm at 11.6.2 or later in both jobs', () => {
    const text = textOf('publish.yml');
    assert.doesNotMatch(text, /NPM_TOKEN|NODE_AUTH_TOKEN|secrets\./u);
    for (const job of Object.values(workflowOf('publish.yml').jobs)) {
        assert.match(commands(job), /npm install --global npm@11\.6\.2/u);
    }
});

test('publish.yml packs the tagged unit in publish mode, smoke-tests the set, then publishes with provenance', () => {
    const { jobs } = workflowOf('publish.yml');
    const pack = commands(jobs['pack'] as Job);
    assert.match(pack, /ci\/unit-dir\.sh/u);
    assert.match(pack, /pack-unit\.ts "\$dir" --publish "\$TAG"/u);
    assert.match(pack, /pack-unit\.ts "\$dir" --dry-run/u);
    assert.ok(pack.indexOf('publish-bite.sh') < pack.indexOf('pack-unit.ts'));
    assert.ok(pack.indexOf('pack-unit.ts') < pack.indexOf('publish-smoke.sh out'));
    assert.match(commands(jobs['publish'] as Job), /npm publish "\.\/\$TGZ" --provenance --access public/u);
});

test('publish.yml checks the release with the unit directory and a tag that is already on npm is skipped', () => {
    const { jobs } = workflowOf('publish.yml');
    assert.match(commands(jobs['pack'] as Job), /PLUGIN_DIR="\$\(bash ci\/unit-dir\.sh "\$id"\)" bash ci\/check-release\.sh "\$TAG"/u);
    assert.match(commands(jobs['publish'] as Job), /is on npm already: nothing to publish/u);
});

test('release.yml resolves the unit directory and passes --latest for tab-recap only', () => {
    const run = commands(workflowOf('release.yml').jobs['release'] as Job);
    assert.match(run, /ci\/unit-dir\.sh "\$plugin"/u);
    assert.match(run, /latest=false; \[ "\$plugin" = tab-recap \] && latest=true/u);
    assert.match(run, /--latest="\$latest"/u);
});
