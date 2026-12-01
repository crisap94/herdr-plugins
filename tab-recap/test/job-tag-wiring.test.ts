import { countOf, textOf } from '@stateforge-labs/session-ledger';
import { swapCustomRunner } from '#src/adapters/harness/custom.ts';
import { instant } from '@stateforge-labs/session-ledger';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fakeOutput, fakeRuntime } from '#test/fakes/harness-runtime.ts';
import type { PolicedRuntime } from '#test/fakes/harness-runtime.ts';
import { briefFor, curatorFor, enumeratorFor, judgeWith, summarizerFor, type Available } from '#src/daemon/backends.ts';
import { must } from '@stateforge-labs/session-ledger';
import { parseDirectory } from '@stateforge-labs/session-ledger';
import type { Directory } from '@stateforge-labs/session-ledger';
import { coverageDeciderFor, deciderFor } from '#src/daemon/deciders.ts';
import { loadSettings } from '#src/daemon/config.ts';
import type { Settings } from '#src/daemon/config.ts';
import type { RecapInput } from '@stateforge-labs/session-ledger';
import type { JobTag } from '#src/recap/domain/job-tag.ts';
import { documentOf } from './fakes/decider-fixtures.ts';
import { parseText } from '@stateforge-labs/session-ledger';

interface Site {
    readonly name: string;
    readonly tag: JobTag;
    readonly call: (config: Settings, available: Available, work: Directory, runtime: PolicedRuntime) => Promise<unknown>;
}

const EMPTY_INPUT: RecapInput = { scope: { id: textOf('tab'), now: instant(0), zone: textOf('UTC') }, agents: [], tasks: [], ledgers: [], notes: [], transcripts: [] };

const WRITE: Site = { name: 'summarizerFor', tag: 'recap-writer', call: (config, available, work, runtime) => summarizerFor(config, available, work, runtime).write({ input: EMPTY_INPUT, language: textOf('en'), previousLanguage: textOf('en') }) };

const SITES: readonly Site[] = [
    WRITE,
    { name: 'enumeratorFor', tag: 'recap-writer', call: (config, available, work, runtime) => enumeratorFor(config, available, work, runtime)?.write(must(parseText('document'))) ?? Promise.resolve(null) },
    { name: 'briefFor', tag: 'compaction-brief', call: (config, available, work, runtime) => briefFor(config, available, work, runtime)?.write(textOf('document')) ?? Promise.resolve(null) },
    { name: 'judgeWith', tag: 'judge', call: (config, available, work, runtime) => judgeWith(config, available, work, runtime)?.ask('score', textOf('document')) ?? Promise.resolve(null) },
    { name: 'curatorFor', tag: 'curator', call: (config, available, work, runtime) => curatorFor(config, available, work, runtime)?.write(must(parseText('document'))) ?? Promise.resolve(null) },
    { name: 'deciderFor', tag: 'decider', call: (config, available, work, runtime) => deciderFor(config, available, work, runtime)?.ask(documentOf({}), new Map()) ?? Promise.resolve(null) },
    { name: 'coverageDeciderFor', tag: 'coverage-check', call: (config, available, work, runtime) => coverageDeciderFor(config, available, work, runtime)?.ask(documentOf({}), new Map()) ?? Promise.resolve(null) },
];

const SETTING_KEYS = ['HERDR_PLUGIN_CONFIG_DIR', 'PATH', 'TAB_RECAP_BACKEND', 'TAB_RECAP_CUSTOM_CMD', 'TAB_RECAP_TELEMETRY_TAGS', 'TAB_RECAP_CLAUDE_POLICY_ACK', 'TAB_RECAP_AUTOCOMPACT_BY', 'TAB_RECAP_AUTOCOMPACT_COVERAGE_BY', 'OTEL_RESOURCE_ATTRIBUTES'];

const CUSTOM_COMMAND = 'tab-recap-fake-custom';

type Backend = 'claude' | 'codex' | 'opencode' | 'custom';

async function withSettings<T>(backend: Backend, tagging: 'on' | 'off', inherited: string | undefined, body: (root: string) => Promise<T>): Promise<T> {
    const root = mkdtempSync(join(tmpdir(), 'job-tag-wiring-'));
    const bin = join(root, 'bin');
    const saved = SETTING_KEYS.map((key) => process.env[key]);
    SETTING_KEYS.forEach((key) => { delete process.env[key]; });
    try {
        mkdirSync(bin);
        Object.assign(process.env, {
            HERDR_PLUGIN_CONFIG_DIR: join(root, 'config'),
            PATH: `${bin}${delimiter}${saved[1] ?? ''}`,
            TAB_RECAP_BACKEND: backend,
            TAB_RECAP_CUSTOM_CMD: CUSTOM_COMMAND,
            TAB_RECAP_TELEMETRY_TAGS: tagging,
            TAB_RECAP_CLAUDE_POLICY_ACK: 'on',
            TAB_RECAP_AUTOCOMPACT_BY: 'recap',
            TAB_RECAP_AUTOCOMPACT_COVERAGE_BY: 'decider',
            ...(inherited === undefined ? {} : { OTEL_RESOURCE_ATTRIBUTES: inherited }),
        });
        return await body(root);
    } finally {
        SETTING_KEYS.forEach((key, at) => { const before = saved[at]; if (before === undefined) { delete process.env[key]; } else { process.env[key] = before; } });
        rmSync(root, { recursive: true, force: true });
    }
}

async function libraryEnvSeenBy(backend: Exclude<Backend, 'custom'>, tagging: 'on' | 'off', site: Site, inherited: string | undefined): Promise<string> {
    return withSettings(backend, tagging, inherited, async (root) => {
        const runtime = fakeRuntime({ scripts: { [backend]: [fakeOutput({ text: 'ok' }), fakeOutput({ text: 'ok' })] } });
        await site.call(loadSettings(), [backend], must(parseDirectory(join(root, 'work'))), runtime);
        const env = runtime.calls[0]?.options.env;
        assert.ok(env?.kind === 'inherit' && env.transform !== undefined, 'the run carries an environment transform');
        return env.transform(inherited === undefined ? {} : { OTEL_RESOURCE_ATTRIBUTES: inherited })['OTEL_RESOURCE_ATTRIBUTES'] ?? '';
    });
}

async function customEnvSeenBy(site: Site, inherited: string): Promise<string> {
    return withSettings('custom', 'on', inherited, async (root) => {
        const seen: string[] = [];
        const restore = swapCustomRunner((_program, _args, options) => {
            seen.push(options.env['OTEL_RESOURCE_ATTRIBUTES'] ?? '');
            return Promise.resolve({ code: countOf(0), stdout: textOf('{"result":"ok","total_cost_usd":0}'), stderr: textOf(''), ending: 'finished' });
        });
        try {
            await site.call(loadSettings(), ['custom'], must(parseDirectory(join(root, 'work'))), fakeRuntime({ scripts: {} }));
        } finally {
            restore();
        }
        assert.equal(seen.length, 1, 'the custom command ran once');
        return seen[0] ?? '';
    });
}

for (const backend of ['claude', 'codex', 'opencode'] as const) {
    for (const site of SITES) {
        test(`${site.name} on ${backend}: the run's environment carries '${site.tag}' in OTEL_RESOURCE_ATTRIBUTES when tagging is on`, async () => {
            assert.equal(await libraryEnvSeenBy(backend, 'on', site, undefined), `harness.job=${site.tag}`);
        });

        test(`${site.name} on ${backend}: the run's environment carries no job tag when tagging is off`, async () => {
            assert.equal(await libraryEnvSeenBy(backend, 'off', site, undefined), '');
        });
    }
}

test('custom: the child gets no job tag with tagging on, and an inherited OTEL_RESOURCE_ATTRIBUTES passes through unchanged', async () => {
    assert.equal(await customEnvSeenBy(WRITE, 'service.name=parent,team=ops'), 'service.name=parent,team=ops');
});

for (const backend of ['claude', 'codex', 'opencode'] as const) {
    test(`${backend}: an inherited OTEL_RESOURCE_ATTRIBUTES is kept with the job tag appended`, async () => {
        assert.equal(await libraryEnvSeenBy(backend, 'on', WRITE, 'service.name=parent,harness.job=old'), 'service.name=parent,harness.job=recap-writer');
    });
}

for (const backend of ['claude', 'codex'] as const) {
    for (const site of SITES) {
        test(`${site.name} on ${backend}: the tagged environment has harness.job and never tab_recap.job`, async () => {
            const seen = await libraryEnvSeenBy(backend, 'on', site, undefined);
            assert.ok(seen.includes(`harness.job=${site.tag}`));
            assert.ok(!seen.includes('tab_recap.job'));
        });
    }

    test(`${backend}: an inherited tab_recap.job entry is foreign text and passes through before harness.job`, async () => {
        assert.equal(await libraryEnvSeenBy(backend, 'on', WRITE, 'service.name=p,tab_recap.job=old'), 'service.name=p,tab_recap.job=old,harness.job=recap-writer');
    });

    test(`${backend}: with tagging off the inherited value passes through unchanged and carries no harness.job`, async () => {
        assert.equal(await libraryEnvSeenBy(backend, 'off', WRITE, 'service.name=p,tab_recap.job=old'), 'service.name=p,tab_recap.job=old');
    });
}
