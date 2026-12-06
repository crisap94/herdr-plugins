import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { daemonHarness, type DaemonHarness, type RunningDaemon } from '#test/support/daemon-harness.ts';
import { Database } from 'bun:sqlite';
import { markStopping } from '../../bin/stop-marker.ts';

const OLD = new Date(1_000_000_000_000);
const POLLS_MS = 3_000;

async function upIn(harness: DaemonHarness): Promise<RunningDaemon> {
    const daemon = await harness.boot();
    await daemon.awaitLog(new RegExp(`daemon ${daemon.pid} up, state in `));
    return daemon;
}

function beatMovesAfter(harness: DaemonHarness, wait: () => Promise<void>): Promise<boolean> {
    const beat = join(harness.stateDir, 'daemon.beat');
    utimesSync(beat, OLD, OLD);
    return wait().then(() => statSync(beat).mtimeMs !== OLD.getTime());
}

const pidfileText = (harness: DaemonHarness): string => (existsSync(join(harness.stateDir, 'daemon.pid')) ? readFileSync(join(harness.stateDir, 'daemon.pid'), 'utf8').trim() : '');

test('a second stop signal during the bounded shutdown is ignored, and the daemon still closes its store and releases its pidfile', async () => {
    const harness = await daemonHarness({ env: { TAB_RECAP_HOSTS: 'terminal' } });
    try {
        const daemon = await upIn(harness);
        markStopping(daemon.root, daemon.pid);
        daemon.signal('SIGTERM');
        daemon.signal('SIGTERM');
        daemon.signal('SIGINT');
        assert.equal(harness.processes.alive(daemon.pid), 'live');
        await harness.advance(1_000);
        assert.equal(await daemon.stopped, 0);
        assert.equal(harness.processes.alive(daemon.pid), 'dead');
        assert.equal(pidfileText(harness), '');
        assert.equal(statSync(join(harness.stateDir, 'tab-recap.db-wal')).size, 0);
    } finally {
        await harness.close();
    }
});

test('the harness resolves stopped only when the daemon exits, after its shutdown has released the store and the pidfile', async () => {
    const harness = await daemonHarness({ env: { TAB_RECAP_HOSTS: 'terminal' } });
    try {
        const daemon = await upIn(harness);
        let settled = false;
        void daemon.stopped.finally(() => { settled = true; });
        daemon.signal('SIGTERM');
        await Promise.resolve();
        assert.equal(settled, false);
        assert.equal(pidfileText(harness), String(daemon.pid));
        await harness.advance(1_000);
        await daemon.stopped;
        assert.equal(pidfileText(harness), '');
    } finally {
        await harness.close();
    }
});

test('a SIGKILLed in-process daemon stops beating and polling, like a killed process', async () => {
    const harness = await daemonHarness({ env: { TAB_RECAP_HOSTS: 'terminal' } });
    try {
        const daemon = await upIn(harness);
        assert.equal(await beatMovesAfter(harness, () => harness.advance(POLLS_MS)), true);
        daemon.signal('SIGKILL');
        assert.equal(await daemon.stopped, 1);
        assert.equal(harness.processes.alive(daemon.pid), 'dead');
        assert.equal(await beatMovesAfter(harness, () => harness.advance(POLLS_MS)), false);
        assert.equal(pidfileText(harness), String(daemon.pid));
    } finally {
        await harness.close();
    }
});

const rowCount = (harness: DaemonHarness): number => {
    const db = new Database(join(harness.stateDir, 'tab-recap.db'), { readonly: true });
    try {
        const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => String(row['name']));
        return tables.reduce((sum, table) => sum + Number(db.prepare(`SELECT count(*) AS n FROM "${table}"`).all()[0]?.['n'] ?? 0), 0);
    } finally {
        db.close();
    }
};

test('a SIGKILLed in-process daemon drops its herdr subscription and writes no row for a later herdr event', async () => {
    const harness = await daemonHarness({ env: { TAB_RECAP_HOSTS: 'terminal' } });
    try {
        const daemon = await upIn(harness);
        await harness.advance(POLLS_MS);
        assert.equal(harness.herdr.subscriberCount() > 0, true);
        daemon.signal('SIGKILL');
        await harness.advance(POLLS_MS);
        assert.equal(harness.herdr.subscriberCount(), 0);
        const before = rowCount(harness);
        harness.herdr.push({ event: 'pane.agent_status_changed', data: { pane_id: 'w1:p1', agent_status: 'working' } });
        await harness.advance(POLLS_MS);
        assert.equal(rowCount(harness), before);
    } finally {
        await harness.close();
    }
});

test('a daemon SIGKILLed before it is up never subscribes to herdr, never logs up, and stays dead', async () => {
    const harness = await daemonHarness({ env: { TAB_RECAP_HOSTS: 'terminal' } });
    try {
        const daemon = harness.start();
        daemon.signal('SIGKILL');
        assert.equal(await daemon.stopped, 1);
        await harness.advance(POLLS_MS);
        await harness.advance(POLLS_MS);
        assert.equal(harness.processes.alive(daemon.pid), 'dead');
        assert.equal(harness.herdr.subscriberCount(), 0);
        assert.doesNotMatch(daemon.log(), / up, state in /);
        daemon.signal('SIGTERM');
        await harness.advance(POLLS_MS);
        assert.equal(harness.herdr.subscriberCount(), 0);
    } finally {
        await harness.close();
    }
});

test('two harnesses closed out of order keep the open one on its own fixture home until the last one closes', async () => {
    const home = process.env['HOME'];
    const first = await daemonHarness();
    const second = await daemonHarness();
    try {
        await first.close();
        assert.equal(process.env['HOME'], second.home);
        assert.equal(process.env['TAB_RECAP_STATE'], second.stateDir);
    } finally {
        await second.close();
    }
    assert.equal(process.env['HOME'], home);
});

test('a stop signal that a tab-recap command asked for ends the daemon with exit 0, and the log says why it stopped', async () => {
    const harness = await daemonHarness({ env: { TAB_RECAP_HOSTS: 'terminal' } });
    try {
        const daemon = await upIn(harness);
        markStopping(daemon.root, daemon.pid);
        daemon.signal('SIGTERM');
        await harness.advance(1_000);
        assert.equal(await daemon.stopped, 0);
        assert.match(daemon.log(), /stopping: a tab-recap command asked for it \(exit 0\)/);
        assert.match(daemon.log(), new RegExp(`daemon ${daemon.pid} stopped`));
    } finally {
        await harness.close();
    }
});

test('a stop signal that no tab-recap command sent ends the daemon with exit 1, so a service manager starts it again, and the log says so', async () => {
    const harness = await daemonHarness({ env: { TAB_RECAP_HOSTS: 'terminal' } });
    try {
        const daemon = await upIn(harness);
        markStopping(daemon.root, daemon.pid + 1);
        daemon.signal('SIGTERM');
        await harness.advance(1_000);
        assert.equal(await daemon.stopped, 1);
        assert.match(daemon.log(), /stopping: a stop signal that no tab-recap command sent, so a service manager may start the daemon again \(exit 1\)/);
        assert.match(daemon.log(), new RegExp(`daemon ${daemon.pid} stopped`));
        assert.equal(harness.processes.alive(daemon.pid), 'dead');
        assert.equal(pidfileText(harness), '');
    } finally {
        await harness.close();
    }
});
