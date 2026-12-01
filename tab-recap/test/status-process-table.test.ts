import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { instant, must, parseDirectory } from '@stateforge-labs/session-ledger';
import { DaemonLock } from '#src/adapters/os/daemon-lock.ts';
import { writeLiveHosts } from '#src/adapters/os/hosts-file.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { parsePid } from '#src/recap/domain/pid.ts';
import { FakeProcessTable, processRow } from '#test/support/fake-process-table.ts';
import { fakeCliDeps, runCli } from '#test/support/cli-in-process.ts';

const DAEMON_PID = 3_999_917;

test('status reads the host lines through the injected process table, so a daemon only the fake table knows shows its terminal as connected', async () => {
    const home = mkdtempSync(join(tmpdir(), 'status-table-'));
    try {
        const state = join(home, 'state');
        mkdirSync(state, { recursive: true });
        const pid = must(parsePid(DAEMON_PID));
        const table = new FakeProcessTable([processRow(DAEMON_PID, 'bun /plugin/src/daemon/launch.mjs')]);
        assert.equal(new DaemonLock(fsPathOf(state), { table }).acquire(pid, null).kind, 'acquired');
        writeLiveHosts(must(parseDirectory(state)), { terminal: { socket: null, state: 'connected', at: instant(0) } }, pid);
        const ran = await runCli(['status'], { env: { HOME: home, TAB_RECAP_STATE: state, HERDR_PLUGIN_CONFIG_DIR: join(home, 'config') } }, fakeCliDeps(table));
        assert.equal(ran.status, 0, ran.stderr);
        assert.ok(ran.stdout.split('\n').includes('terminal connected'), ran.stdout);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});
