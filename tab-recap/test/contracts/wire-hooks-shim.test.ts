import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderCurlShim } from '@stateforge-labs/harness-hooks';
import { HOOK_LIMITS } from '#src/wire/hooks/contract.ts';
import { hookShimPath, hooksSocketPath } from '#src/wire/paths.ts';
import { hookFixture } from './wire/fakes/fake-harness.ts';
import type { FakeHookBehaviour } from './wire/fakes/fake-hook-endpoint.ts';

const BEHAVIOURS: readonly FakeHookBehaviour[] = ['absent', 'refuses', 'status-500', 'status-403', 'body-text', 'slow'];

function shimIn(stateDir: string, timeoutMs?: number): string {
    const text = renderCurlShim({ harness: 'claude', socketPath: hooksSocketPath(stateDir), tokenSource: 'none', failClosed: false, ...(timeoutMs === undefined ? {} : { timeoutMs }) });
    writeFileSync(hookShimPath(stateDir, 'claude'), text, { mode: 0o700 });
    return text;
}

async function inStateDir(run: (stateDir: string) => Promise<void>): Promise<void> {
    const stateDir = mkdtempSync(join(tmpdir(), 'wire-shim-'));
    try {
        await run(stateDir);
    } finally {
        rmSync(stateDir, { recursive: true, force: true });
    }
}

test('the shim rendered with the contract options posts to /hook/claude over hooks.sock with no token and waits HOOK_LIMITS.shimMs', async () => {
    await inStateDir(async (stateDir) => {
        const text = shimIn(stateDir);
        assert.ok(text.includes(`--max-time '${HOOK_LIMITS.shimMs / 1000}'`));
        assert.ok(text.includes(`--unix-socket '${hooksSocketPath(stateDir)}'`));
        assert.ok(text.includes(`'http://localhost/hook/claude'`));
        assert.ok(text.includes('set --\n'));
        assert.equal(text.includes('authorization'), false);
    });
});

test('shim-failures.tsv has one row per endpoint behaviour, each expecting {} and exit 0', () => {
    const rows = hookFixture('shim-failures.tsv').split('\n').filter((line) => line.length > 0);
    assert.equal(rows[0], 'case\tendpoint\tstdout\texit');
    const body = rows.slice(1).map((line) => line.split('\t'));
    assert.deepEqual(body.map(([, endpoint]) => endpoint), BEHAVIOURS);
    for (const [name, , stdout, code] of body) assert.deepEqual([stdout, code], ['{}', '0'], name);
});
