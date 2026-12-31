import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HARNESS_BINARY, harnessBinary } from '@stateforge-labs/harness-adapters';
import { AUTO_ORDER, BACKEND_IDS, isUnknown, must, parseDirectory, parseNonEmptyText, parseText, textOf } from '@stateforge-labs/session-ledger';
import { presenceOnPath } from '#src/adapters/harness/on-path.ts';
import { LIBRARY_IDS, ackEnvFor, type LibraryKey } from '#src/adapters/harness/library-constants.ts';
import { HcCoreAgents } from '#src/adapters/herdr-core/agents.ts';
import { KIND_OF_APP } from '#src/adapters/herdr-core/kinds.ts';
import type { HcCallResult, HcTerminal } from '#src/adapters/herdr-core/sdk-core.ts';
import { configOf } from '#src/daemon/config-of.ts';
import { MAKERS } from '#src/daemon/harness-makers.ts';
import { parseAgentKind } from '#src/recap/domain/ids.ts';
import type { FsPath } from '#src/recap/domain/fs-path.ts';
import { parseFsPath } from '#src/recap/domain/fs-path.ts';
import { paneId } from '#test/support/ids.ts';
import { fakeOutput, fakeRuntime, ask, choice } from '#test/fakes/harness-runtime.ts';
import type { PolicedRuntime } from '#test/fakes/harness-runtime.ts';

const fsPath = (path: string): FsPath => must(parseFsPath(path));

const makeExecutable = (dir: string, name: string): void => {
    const file = join(dir, name);
    writeFileSync(file, '#!/bin/sh\n');
    chmodSync(file, 0o755);
};

test('every harness binary in HARNESS_BINARY and AUTO_ORDER resolves through harnessBinary(id) on PATH', () => {
    const ids = new Set<string>([...AUTO_ORDER, ...Object.keys(HARNESS_BINARY)]);
    for (const id of ids) {
        const dir = mkdtempSync(join(tmpdir(), `on-path-${id}-`));
        try {
            const binary = Object.hasOwn(HARNESS_BINARY, id) ? harnessBinary(id as keyof typeof HARNESS_BINARY) : id;
            const kind = must(parseAgentKind(id));
            assert.equal(presenceOnPath(kind, [fsPath(dir)]), 'absent', id);
            if (binary !== id) {
                makeExecutable(dir, id);
                assert.equal(presenceOnPath(kind, [fsPath(dir)]), 'absent', `${id} must not match raw id when binary is ${binary}`);
                rmSync(join(dir, id));
            }
            makeExecutable(dir, binary);
            assert.equal(presenceOnPath(kind, [fsPath(dir)]), 'present', `${id} should match ${binary}`);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }
});

test('every KIND_OF_APP alias normalizes through HcCoreAgents.status() without leaking raw app names', async () => {
    for (const [rawApp, expectedKind] of KIND_OF_APP) {
        const terminal = {
            app: must(parseNonEmptyText(rawApp)),
            status: must(parseNonEmptyText('idle')),
        } as unknown as HcTerminal;
        const agents = new HcCoreAgents(
            async () => ({ kind: 'seen', terminal }),
            { call: async (): Promise<HcCallResult> => ({ kind: 'answer', value: {} as never }) },
        );
        const found = await agents.status(paneId('hc:t1'));
        assert.equal(found.kind, 'agent', rawApp);
        assert.equal(found.agent, expectedKind, `${rawApp} -> ${expectedKind}`);
        if (rawApp !== expectedKind) {
            assert.notEqual(found.agent, rawApp, `${rawApp} leaked through status()`);
        }
    }
});

test('every library backend in BACKEND_IDS and MAKERS enforces its own login-store policy ack without blaming another harness', async () => {
    const libraryKeys: readonly LibraryKey[] = Object.values(LIBRARY_IDS);
    const dir = mkdtempSync(join(tmpdir(), 'policy-ack-'));
    try {
        for (const id of BACKEND_IDS) {
            const key = libraryKeys.find((candidate) => candidate === id);
            if (key === undefined) {
                continue;
            }
            const ownKey = ackEnvFor(key);
            const otherIds = libraryKeys.filter((other) => other !== key);
            const makeRuntime = (): PolicedRuntime => {
                const base = fakeRuntime({ scripts: { [key]: [fakeOutput({ text: 'ok' })] } });
                return {
                    ...base,
                    policyNotice: (target, mode) => (target === key && mode === 'login-store' ? { harness: target, mode: 'login-store', quotes: [], retrievedAt: 'now' } : null),
                };
            };

            const offConfig = configOf(() => undefined, fsPath(dir)).loadSettings();
            const offRuntime = makeRuntime();
            const off = await MAKERS[key](offConfig, must(parseDirectory('/work')), offRuntime).run(ask('do', 'in'), choice('', 'low'));
            assert.ok(isUnknown(off) && off.why.why === 'failed', `${key} must refuse when unacknowledged`);
            assert.equal(offRuntime.calls.length, 0, `${key} must not invoke runtime when unacknowledged`);
            assert.ok(off.why.detail.includes(ownKey), `${key} refusal must name ${ownKey}, got: ${off.why.detail}`);
            assert.ok(off.why.detail.startsWith(`${key} is not acknowledged`), `${key} refusal must name ${key}, got: ${off.why.detail}`);
            for (const other of otherIds) {
                assert.equal(off.why.detail.includes(ackEnvFor(other)), false, `${key} refusal must not blame ${other}`);
            }

            const onConfig = configOf((envKey) => (envKey === ownKey ? must(parseText('on')) : undefined), fsPath(dir)).loadSettings();
            const onRuntime = makeRuntime();
            const on = await MAKERS[key](onConfig, must(parseDirectory('/work')), onRuntime).run(ask('do', 'in'), choice('', 'low'));
            assert.equal(on.kind, 'ran', `${key} must run when ${ownKey}=on`);
            assert.equal(onRuntime.calls.length, 1, `${key} must invoke runtime once`);
            assert.deepEqual(onRuntime.calls[0]?.options.credential, { mode: 'login-store', acknowledgePolicy: true });
            assert.equal(textOf(on.text), 'ok');
        }
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
