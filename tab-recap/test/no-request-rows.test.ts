import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { instant, textOf } from '@stateforge-labs/session-ledger';
import { RequestsStore } from '#src/adapters/db/requests.ts';
import { daemonHarness, type DaemonHarness, type RunningDaemon } from '#test/support/daemon-harness.ts';
import { paneId, tabId } from '#test/support/ids.ts';
import { countOfRows } from '#test/support/request-rows.ts';

const OLD = new Date(1_000_000_000_000);
const THREE_BEATS_MS = 3_000;

async function upIn(harness: DaemonHarness): Promise<RunningDaemon> {
    const daemon = await harness.boot();
    await daemon.awaitLog(new RegExp(`daemon ${daemon.pid} up, state in `));
    return daemon;
}

function withDatabase<T>(harness: DaemonHarness, use: (db: Database) => T): T {
    const db = new Database(join(harness.stateDir, 'tab-recap.db'));
    try {
        return use(db);
    } finally {
        db.close();
    }
}

function writeEveryKind(harness: DaemonHarness): void {
    withDatabase(harness, (db) => {
        const requests = new RequestsStore(db, () => instant(1));
        requests.request(tabId('w1:t1'));
        requests.requestVisibility({ target: paneId('w1:t1'), visibility: 'toggle' });
        requests.requestCompact({ tab: tabId('w1:t1'), pane: paneId('w1:p1'), note: textOf('keep the plan') });
        requests.requestCurate(tabId('w1:t1'));
        requests.requestHandoff({ tab: tabId('w1:t1'), pane: paneId('w1:p1'), toPane: paneId('w1:p2'), note: null, refresh: 'as-is', source: { kind: 'live' } });
    });
}

const rowsLeft = (harness: DaemonHarness): number => withDatabase(harness, (db) => countOfRows({ db }));

test('a row written into the request table is never taken: five kinds stay where they are after many ticks, and no compaction or handoff starts', async () => {
    const harness = await daemonHarness({ env: { TAB_RECAP_HOSTS: 'terminal' } });
    try {
        const daemon = await upIn(harness);
        writeEveryKind(harness);
        assert.equal(rowsLeft(harness), 5);
        for (let tick = 0; tick < 5; tick += 1) { await harness.advance(THREE_BEATS_MS); }
        assert.equal(rowsLeft(harness), 5);
        assert.doesNotMatch(daemon.log(), /compaction w1:t1|curator|handoff hnd_/);
    } finally {
        await harness.close();
    }
});

test('the one-second timer still beats the pidfile', async () => {
    const harness = await daemonHarness({ env: { TAB_RECAP_HOSTS: 'terminal' } });
    try {
        await upIn(harness);
        const beat = join(harness.stateDir, 'daemon.beat');
        utimesSync(beat, OLD, OLD);
        await harness.advance(THREE_BEATS_MS);
        assert.notEqual(statSync(beat).mtimeMs, OLD.getTime());
    } finally {
        await harness.close();
    }
});

test('the one-second timer still follows the hosts: a host switched off ends the daemon', async () => {
    const harness = await daemonHarness({ env: { TAB_RECAP_HOSTS: 'terminal' } });
    try {
        const daemon = await upIn(harness);
        writeFileSync(join(harness.stateDir, 'disabled'), '');
        await harness.advance(THREE_BEATS_MS);
        assert.match(daemon.log(), /stopping: no host is switched on/);
    } finally {
        await harness.close();
    }
});
