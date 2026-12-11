import { test } from 'node:test';
import type { FsPath } from '#src/recap/domain/fs-path.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStoreAt, type Store } from '#src/adapters/db/database.ts';
import { desktopFrontend } from '#src/adapters/desktop/frontend.ts';
import { parseSocketPath } from '#src/adapters/herdr-core/sdk-core.ts';
import { DaemonBus } from '#src/adapters/api/bus.ts';
import { GuiPublisher } from '#src/adapters/desktop/publisher.ts';
import { must, duration, parseNonEmptyText } from '@stateforge-labs/session-ledger';
import { YES, NO } from '#src/recap/domain/gui-tab-parts.ts';
import { parseCount } from '@stateforge-labs/session-ledger';
import { parseDirectory } from '@stateforge-labs/session-ledger';
import { tabId } from '#test/support/ids.ts';
import { instant, type Instant } from '@stateforge-labs/session-ledger';
import { blankRecap, type Recap } from '@stateforge-labs/session-ledger';
import { type LegacyRecords as Records } from '@stateforge-labs/session-ledger';
import type { TabViewStore } from '#src/ports/tab-views.ts';
import { textOf } from '@stateforge-labs/session-ledger';

const DEAD_SOCKET = must(parseSocketPath(join(mkdtempSync(join(tmpdir(), 'tr-core-')), 'none.sock')));

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function stateStore(): { root: string; store: Store } {
    const root = mkdtempSync(join(tmpdir(), 'desktop-wire-'));
    const opened = openStoreAt(join(root, 'tab-recap.db') as FsPath);
    if (opened.kind !== 'ready') { throw new Error('store'); }
    return { root, store: opened };
}

async function appears(path: string): Promise<boolean> {
    for (let n = 0; n < 100 && !existsSync(path); n += 1) { await sleep(20); }
    return existsSync(path);
}

function reachable(port: number): Promise<boolean> {
    return new Promise((resolve) => {
        const socket = connect(port, '127.0.0.1');
        socket.on('connect', () => { socket.destroy(); resolve(true); });
        socket.on('error', () => { resolve(false); });
    });
}

test('the desktop frontend starts the API with the store and stops it before the store closes', async () => {
    const { root, store } = stateStore();
    process.env['TAB_RECAP_STATE'] = root;
    delete process.env['TAB_RECAP_API'];
    delete process.env['TAB_RECAP_GUI_DIR'];
    const wrapped = desktopFrontend(DEAD_SOCKET).wrap(store, () => undefined, () => Promise.resolve());
    const path = join(root, 'desktop', 'gui', 'api.json');
    assert.ok(await appears(path));
    const found = JSON.parse(readFileSync(path, 'utf8'));
    const reply = await fetch(`http://127.0.0.1:${found.port}/v1/health`, { headers: { authorization: `Bearer ${found.token}` } });
    assert.equal(reply.status, 200);
    assert.ok(await reachable(found.port));
    wrapped.close();
    await sleep(100);
    assert.equal(existsSync(path), false);
    assert.equal(await reachable(found.port), false);
});

test('TAB_RECAP_API=off starts nothing', async () => {
    const { root, store } = stateStore();
    process.env['TAB_RECAP_STATE'] = root;
    process.env['TAB_RECAP_API'] = 'off';
    delete process.env['TAB_RECAP_GUI_DIR'];
    const wrapped = desktopFrontend(DEAD_SOCKET).wrap(store, () => undefined, () => Promise.resolve());
    await sleep(300);
    assert.equal(existsSync(join(root, 'desktop', 'gui', 'api.json')), false);
    wrapped.close();
    delete process.env['TAB_RECAP_API'];
});

test('the publisher feeds the bus after each file write and leaves api.json alone', () => {
    const dir = must(parseDirectory(mkdtempSync(join(tmpdir(), 'desktop-pub-'))));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'api.json'), '{"keep":true}');
    const bus = new DaemonBus((): Instant => instant(1));
    const records = { readRecap: (tab: string): Recap => ({ ...blankRecap(tabId(tab)), at: instant(1000), backend: textOf('custom') }) } as unknown as Records;
    const views: TabViewStore = { readTab: (): null => null, writeTab: (): void => undefined, tabOf: (): null => null };
    const publisher = new GuiPublisher({ dir, records, views, now: (): Instant => instant(5), log: (): void => undefined, bus });
    publisher.publish(tabId('t1'));
    publisher.publish(tabId('t2'));
    assert.deepEqual(bus.since(must(parseCount(0))).events.map((event) => [event.topic, event.tab]), [['tab', 't1'], ['index', null], ['tab', 't2'], ['index', null]]);
    assert.equal(readFileSync(join(dir, 'api.json'), 'utf8'), '{"keep":true}');
});

test('waitFor answers yes on changed and no on timeout and on abort, and adds nothing to the ring', async () => {
    const bus = new DaemonBus((): Instant => instant(1));
    const id = must(parseNonEmptyText('h1'));
    const woken = bus.waitFor('handoff', id, duration(5000), new AbortController().signal);
    bus.changed('handoff', id);
    assert.equal(await woken, YES);
    assert.equal(await bus.waitFor('handoff', id, duration(20), new AbortController().signal), NO);
    const gone = new AbortController();
    const aborted = bus.waitFor('compaction', id, duration(5000), gone.signal);
    gone.abort();
    assert.equal(await aborted, NO);
    assert.equal(bus.current(), must(parseCount(0)));
    assert.equal(bus.since(must(parseCount(0))).events.length, 0);
});
