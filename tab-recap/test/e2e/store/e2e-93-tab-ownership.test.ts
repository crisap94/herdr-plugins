import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeHcCore } from '@stateforge-labs/herdr-sdk/core/test-kit';
import { countOf, instant, textOf, usdOf, type Clock, type Instant, type Operation } from '@stateforge-labs/session-ledger';
import { openStoreAt, type Store } from '#src/adapters/db/database.ts';
import { TabHostsRepository } from '#src/adapters/db/tab-hosts.ts';
import type { DesktopServing } from '#src/adapters/desktop/frontend.ts';
import { HostRouter } from '#src/daemon/host-router.ts';
import { hostsSetting } from '#src/daemon/config.ts';
import { stageHosts, storeHostOf } from '#src/daemon/hosts.ts';
import { DesktopGate, hostView, ownedStore, ownerForOf, sharedStore } from '#src/daemon/owned-store.ts';
import type { Fleet } from '#src/ports/fleet.ts';
import type { RecapHost, RecapHostName } from '#src/ports/recap-host.ts';
import { forgetClosedTabs } from '#src/recap/application/retention.ts';
import type { Informer } from '#src/recap/application/informer.ts';
import { allHiddenOf, emptyBoard, type Board } from '#src/recap/domain/board.ts';
import type { FsPath } from '#src/recap/domain/fs-path.ts';
import { paneIdOf, type ScopeId } from '#src/recap/domain/ids.ts';
import { cursor, recordOps } from '#test/db/support.ts';
import { tabId } from '#test/support/ids.ts';
import { viewRecord } from '#test/support/tab-view-records.ts';
import { dumpOf, missingRows, sameRows, type Dump } from '#test/unify/store-dump.ts';
import { columnsWorld, type ColumnsWorld, type TabSpec } from '../support/columns-world.ts';

const DESK = 'tb00000000000000000000000001';
const FIRST_SEEN = 'tb00000000000000000000000002';
const ROLLED_BACK = 'tb00000000000000000000000003';
const ON_DESKTOP_BOARD = 'tb00000000000000000000000004';
const DESK_PANE = 't19';
const DAY = 86_400_000;
const WITHIN = 15_000;

const AREA = { x: 0, y: 0, width: 189, height: 40 };
const TERMINAL_TAB: TabSpec = { tab: 'w1:t1', area: AREA, panes: [{ id: 'w1:p1', agent: 'claude', tab: 'w1:t1', rect: AREA }], splits: [] };

const nap = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

const add = (text: string): Operation => ({ op: 'add', section: 'now', text: textOf(text), why: null, ref: null, at: null, agent: null });

const opened = (path: string): Store => {
    const store = openStoreAt(path as FsPath);
    assert.equal(store.kind, 'ready');
    return store;
};

interface Seeded {
    readonly tab: string;
    readonly pane: string;
    readonly host: RecapHostName | null;
    readonly at?: number;
}

function seedTab(store: Store, seed: Seeded): void {
    const at = seed.at ?? 1000;
    recordOps(store, { scope: tabId(seed.tab), at: instant(at), cause: 'requested', backend: textOf('fake'), language: textOf('en'), costUsd: usdOf(0), error: null, sessions: [cursor(seed.pane)], tasks: [{ id: textOf('t1'), name: textOf(`work in ${seed.tab}`), sessions: [paneIdOf(seed.pane)] }], ops: [{ task: textOf('t1'), ops: [add(`busy in ${seed.tab}`)] }] });
    store.views.writeTab(viewRecord({ tab: seed.tab, column: null, at, lanes: [{ pane: seed.pane, agent: 'claude', status: 'working', title: seed.pane, cwd: '/work' }] }));
    if (seed.host !== null) {
        store.tabHosts.claim(tabId(seed.tab), seed.host);
    }
}

function seedStore(path: string, seeds: readonly Seeded[], hidden: readonly string[] = []): void {
    const store = opened(path);
    seeds.forEach((seed) => { seedTab(store, seed); });
    if (hidden.length > 0) {
        store.visibility.writeHidden({ all: allHiddenOf(false), hidden: hidden.map((tab) => textOf(tab)), shown: [] });
    }
    store.close();
}

function rows(path: string, statement: string, ...values: readonly string[]): readonly Record<string, unknown>[] {
    const db = new Database(path, { readonly: true });
    try {
        return db.prepare(statement).all(...values).map((row) => Object.assign({}, row));
    } finally {
        db.close();
    }
}

const ownerRow = (path: string, tab: string): unknown => rows(path, 'SELECT host FROM tab_host WHERE tab_id = ?', tab)[0]?.['host'];
const chaptersOf = (path: string, prefix: string): number => rows(path, 'SELECT count(*) AS n FROM chapter WHERE tab_id LIKE ?', `${prefix}%`)[0]?.['n'] as number;
const closedOf = (path: string, prefix: string): number => rows(path, 'SELECT count(*) AS n FROM closed_lane WHERE tab_id LIKE ?', `${prefix}%`)[0]?.['n'] as number;
const rowsOfTab = (dump: Dump, table: string, tab: string): readonly string[] => (dump.tables[table] ?? []).filter((row) => row.includes(JSON.stringify(tab)));

async function until(ready: () => boolean, what: string, log: () => string = () => ''): Promise<void> {
    const deadline = Date.now() + WITHIN;
    while (!ready() && Date.now() < deadline) {
        await nap(25);
    }
    assert.ok(ready(), `${what}; the log ends: ${log().slice(-600)}`);
}

const dbOf = (world: ColumnsWorld): string => join(world.world.stateDir, 'tab-recap.db');
const snapshots = (world: ColumnsWorld): number => world.requests('session.snapshot').length;

async function stopDaemon(world: ColumnsWorld): Promise<void> {
    const pid = world.world.pidfile().pid;
    if (pid !== null) {
        process.kill(pid, 'SIGTERM');
        await world.world.awaitGone(pid, { within: 25_000 });
    }
}

const deskAgent = (address: string, tab: string, pid = 4242): Record<string, unknown> => ({
    address, state: 'live', cwd: '/work', title: `title of ${address}`, labels: { 'herdr.tab': tab, 'herdr.space': 'sp1', where: 'S / 1' },
    foreground: { pid, cwd: '/work', name: 'claude' }, status: { app: 'claude-code', state: 'working' },
});

let scratch: string;

before(() => {
    scratch = mkdtempSync(join(tmpdir(), 'e2e-93-'));
    mkdirSync(join(scratch, 'home', '.claude'), { recursive: true });
});

after(() => {
    rmSync(scratch, { recursive: true, force: true });
});

const absentCore = (): string => join(scratch, 'hc-absent.sock');
const legacyGui = (): string => join(scratch, 'g4');
const withoutRemoved = (dump: Dump): Dump => ({ version: dump.version, tables: Object.fromEntries(Object.entries(dump.tables).map(([table, list]) => [table, list.filter((row) => !row.includes('"w1:t2"') && !row.includes(`"${ON_DESKTOP_BOARD}"`))])) });

const DAEMON_WRITES = new Set(['tab', 'lane', 'run', 'chapter', 'closed_lane', 'tab_visibility', 'tab_host', 'ledger_task', 'task', 'fact', 'boundary', 'pane_worktree', 'request', 'lane_event', 'store_meta']);

describe('boot on a two-host store with only herdr live retires no desktop tab', () => {
    let world: ColumnsWorld;
    let was: Dump;
    let later: Dump;
    let deskChapters = 0;
    let deskClosed = 0;

    before(async () => {
        world = await columnsWorld({ TAB_RECAP_HOSTS: 'terminal,desktop', HC_SOCKET: absentCore(), TAB_RECAP_GUI_DIR: join(scratch, 'g1') });
        seedStore(dbOf(world), [{ tab: 'w1:t1', pane: 'w1:p1', host: 'terminal' }, { tab: 'w1:t9', pane: 'w1:p8', host: 'terminal' }, { tab: DESK, pane: DESK_PANE, host: 'desktop' }]);
        was = dumpOf(dbOf(world));
        deskChapters = chaptersOf(dbOf(world), 'tb');
        deskClosed = closedOf(dbOf(world), 'tb');
        world.show(TERMINAL_TAB);
        await world.started();
        await until(() => snapshots(world) >= 2, 'the terminal host took two snapshots', () => world.world.log());
        await world.world.awaitLog(/tab w1:t9: gone from herdr, its tasks are retired/);
        await until(() => closedOf(dbOf(world), 'w1:t9') > 0, 'w1:t9 lane closed', () => world.world.log());
        await world.quiet();
        await stopDaemon(world);
        later = dumpOf(dbOf(world));
    });

    test('no new chapter and no closed lane is written for the desktop tab', () => {
        assert.equal(chaptersOf(dbOf(world), 'tb'), deskChapters);
        assert.equal(closedOf(dbOf(world), 'tb'), deskClosed);
    });

    test('the terminal tab that herdr no longer shows is retired and its lane closed, as today', () => {
        assert.ok(chaptersOf(dbOf(world), 'w1:t9') > 1);
        assert.ok(closedOf(dbOf(world), 'w1:t9') > 0);
    });

    test('the desktop tab keeps its lanes and every one of its rows', () => {
        assert.equal(rowsOfTab(later, 'lane', DESK).length, 1);
        for (const table of ['chapter', 'closed_lane', 'fact', 'task', 'lane']) {
            assert.deepEqual(rowsOfTab(later, table, DESK), rowsOfTab(was, table, DESK), table);
        }
        assert.equal(ownerRow(dbOf(world), DESK), 'desktop');
    });

    test('no table outside what the running daemon writes changes', () => {
        const kept = Object.keys(was.tables).filter((table) => !DAEMON_WRITES.has(table));
        assert.deepEqual(sameRows(was, later, kept), []);
        assert.deepEqual(missingRows(was, later, 'tab_host'), []);
    });

    after(async () => {
        await world.close();
    });
});

describe('and the mirror: only herdr-core live retires no terminal tab', () => {
    let world: ColumnsWorld;
    let core: FakeHcCore;
    let was: Dump;
    let later: Dump;
    let terminalChapters = 0;
    let terminalClosed = 0;

    before(async () => {
        core = await FakeHcCore.start();
        core.terminals = [deskAgent(DESK_PANE, DESK)];
        const gui = join(scratch, 'g2');
        world = await columnsWorld({ TAB_RECAP_HOSTS: 'terminal,desktop', HC_SOCKET: core.path, TAB_RECAP_GUI_DIR: gui });
        seedStore(dbOf(world), [{ tab: 'w1:t1', pane: 'w1:p1', host: 'terminal' }, { tab: 'w1:t9', pane: 'w1:p8', host: 'terminal' }, { tab: DESK, pane: DESK_PANE, host: 'desktop' }], ['w1:t9']);
        was = dumpOf(dbOf(world));
        terminalChapters = chaptersOf(dbOf(world), 'w1:');
        terminalClosed = closedOf(dbOf(world), 'w1:');
        await world.world.herdr.stop();
        await world.started();
        await until(() => existsSync(join(gui, 'gui', `${DESK}.json`)), 'the desktop host published its tab', () => world.world.log());
        await world.quiet();
        await stopDaemon(world);
        later = dumpOf(dbOf(world));
    });

    test('no new chapter and no closed lane is written for a terminal tab', () => {
        assert.equal(chaptersOf(dbOf(world), 'w1:'), terminalChapters);
        assert.equal(closedOf(dbOf(world), 'w1:'), terminalClosed);
    });

    test('the tab_visibility rows are byte-identical', () => {
        assert.ok((was.tables['tab_visibility'] ?? []).length > 0);
        assert.deepEqual(sameRows(was, later, ['tab_visibility']), []);
    });

    test('the terminal tabs keep every one of their rows', () => {
        for (const tab of ['w1:t1', 'w1:t9']) {
            for (const table of ['chapter', 'closed_lane', 'fact', 'task', 'lane']) {
                assert.deepEqual(rowsOfTab(later, table, tab), rowsOfTab(was, table, tab), `${tab} ${table}`);
            }
        }
    });

    after(async () => {
        await world.close();
        await core.stop();
    });
});

describe('a tab first seen by a host is owned by it before anything is written for it', () => {
    let world: ColumnsWorld;
    let core: FakeHcCore;
    const orphans: string[] = [];
    let owner: unknown = null;

    before(async () => {
        core = await FakeHcCore.start();
        core.terminals = [deskAgent('t29', FIRST_SEEN)];
        world = await columnsWorld({ TAB_RECAP_HOSTS: 'terminal,desktop', HC_SOCKET: core.path, TAB_RECAP_GUI_DIR: join(scratch, 'g3') });
        opened(dbOf(world)).close();
        const state = { polling: true };
        const poll = (async (): Promise<void> => {
            while (state.polling) {
                const seen = rows(dbOf(world), 'SELECT (SELECT count(*) FROM tab WHERE id = ?1) AS tabs, (SELECT count(*) FROM lane WHERE tab_id = ?1) AS lanes, (SELECT count(*) FROM run JOIN chapter ON chapter.id = run.chapter_id WHERE chapter.tab_id = ?1) AS runs, (SELECT count(*) FROM tab_host WHERE tab_id = ?1) AS owned', FIRST_SEEN)[0] ?? {};
                if ((Number(seen['tabs']) > 0 || Number(seen['lanes']) > 0 || Number(seen['runs']) > 0) && Number(seen['owned']) === 0) {
                    orphans.push(JSON.stringify(seen));
                }
                await nap(20);
            }
        })();
        await world.started();
        await until(() => rows(dbOf(world), 'SELECT 1 FROM lane WHERE tab_id = ?', FIRST_SEEN).length > 0, 'the desktop lane was written', () => world.world.log());
        await nap(500);
        state.polling = false;
        await poll;
        owner = ownerRow(dbOf(world), FIRST_SEEN);
    });

    test('no poll saw a tab, lane or run row of the tab without its tab_host row', () => {
        assert.deepEqual(orphans, []);
    });

    test('the tab is owned by the desktop host', () => {
        assert.equal(owner, 'desktop');
    });

    test('the daemon log has no foreign key failure', () => {
        assert.doesNotMatch(world.world.log(), /FOREIGN KEY constraint failed/);
    });

    after(async () => {
        await world.close();
        await core.stop();
    });
});

describe('legacy unowned tabs go to the store\'s host, not to whichever host is enabled', () => {
    let world: ColumnsWorld;

    before(async () => {
        world = await columnsWorld({ TAB_RECAP_HOSTS: 'terminal,desktop', HC_SOCKET: absentCore(), TAB_RECAP_GUI_DIR: legacyGui() });
        seedStore(dbOf(world), [{ tab: 'w1:t1', pane: 'w1:p1', host: null }]);
        assert.equal(ownerRow(dbOf(world), 'w1:t1'), undefined);
        await world.started();
        await until(() => existsSync(join(legacyGui(), 'gui', 'api.json')), 'the desktop API is up', () => world.world.log());
        await world.quiet();
    });

    test('the unowned terminal tab is claimed for the terminal', () => {
        assert.equal(ownerRow(dbOf(world), 'w1:t1'), 'terminal');
    });

    test('no desktop GUI file is written for it', () => {
        assert.ok(!readdirSync(join(legacyGui(), 'gui')).some((name) => name.startsWith(encodeURIComponent('w1:t1'))));
    });

    after(async () => {
        await stopDaemon(world);
        await world.close();
    });
});

describe('retention with both hosts blind follows today\'s rule for each host\'s tabs', () => {
    let world: ColumnsWorld;
    const now = Date.now();
    let was: Dump;
    let later: Dump;

    before(async () => {
        world = await columnsWorld({ TAB_RECAP_HOSTS: 'terminal,desktop', HC_SOCKET: absentCore(), TAB_RECAP_GUI_DIR: join(scratch, 'g5') });
        const old = now - 40 * DAY;
        seedStore(dbOf(world), [
            { tab: 'w1:t1', pane: 'w1:p1', host: 'terminal', at: now - DAY },
            { tab: 'w1:t2', pane: 'w1:p2', host: 'terminal', at: old },
            { tab: DESK, pane: DESK_PANE, host: 'desktop', at: now - DAY },
            { tab: ON_DESKTOP_BOARD, pane: 't49', host: 'desktop', at: old },
        ]);
        await world.world.herdr.stop();
        await world.started();
        await world.world.awaitLog(/blind at /);
        await world.quiet();
        await stopDaemon(world);
        was = dumpOf(dbOf(world));
        const store = opened(dbOf(world));
        const clock: Clock = { now: (): Instant => instant(now) };
        forgetClosedTabs({ retention: store.retention, closures: store.closedLanes, clock, days: () => countOf(30), log: () => undefined });
        store.close();
        later = dumpOf(dbOf(world));
    });

    test('a tab younger than keepDays is kept, for each host', () => {
        assert.equal(ownerRow(dbOf(world), 'w1:t1'), 'terminal');
        assert.equal(ownerRow(dbOf(world), DESK), 'desktop');
        assert.equal(rows(dbOf(world), 'SELECT 1 FROM tab WHERE id IN (?, ?)', 'w1:t1', DESK).length, 2);
    });

    test('a tab older than keepDays is removed with its tab_host row, for each host', () => {
        assert.equal(rows(dbOf(world), 'SELECT 1 FROM tab WHERE id IN (?, ?)', 'w1:t2', ON_DESKTOP_BOARD).length, 0);
        assert.equal(ownerRow(dbOf(world), 'w1:t2'), undefined);
        assert.equal(ownerRow(dbOf(world), ON_DESKTOP_BOARD), undefined);
    });

    test('no other tab\'s rows change', () => {
        assert.deepEqual(sameRows(withoutRemoved(was), withoutRemoved(later), ['tab', 'lane', 'tab_host', 'chapter', 'closed_lane']), []);
    });

    after(async () => {
        await world.close();
    });
});

class ClaimThrowsOnce extends TabHostsRepository {
    private thrown = false;

    override claim(tab: ScopeId, host: RecapHostName): void {
        if (!this.thrown) {
            this.thrown = true;
            throw new Error('the claim failed');
        }
        super.claim(tab, host);
    }
}

const boardHolding = (tab: string): Board => ({ ...emptyBoard(), opening: new Set([tabId(tab)]) });

const stubHost = (name: RecapHostName, board: Board): RecapHost => ({
    name,
    session: () => Promise.resolve(null),
    fleet: () => ({}) as Fleet,
    live: () => ({ fleet: {} as Fleet, informer: { current: board } as Informer }),
    start: () => Promise.resolve(),
    halt: () => Promise.resolve(),
    release: () => Promise.resolve(),
    stop: () => Promise.resolve(),
    stopping: () => Promise.resolve(),
});

describe('in-process ownership', () => {
    let root: string;
    let store: Store;
    let path: string;

    const fresh = (name: string): void => {
        root = mkdtempSync(join(scratch, `${name}-`));
        path = join(root, 'tab-recap.db');
        store = opened(path);
    };

    test('the claim commits with the write that creates the tab', () => {
        fresh('claim-commits');
        try {
            const raw: Store = { ...store, tabHosts: new ClaimThrowsOnce(store.db) };
            const staged = stageHosts(raw, { names: ['terminal', 'desktop'], storeHost: 'terminal' });
            const view = hostView(staged.shared, raw, 'desktop');
            const record = viewRecord({ tab: ROLLED_BACK, column: null, at: 5000, lanes: [{ pane: 't39', agent: 'claude', status: 'idle', title: 'x', cwd: '/work' }] });
            assert.throws(() => { view.views.writeTab(record); }, /the claim failed/);
            const gone = dumpOf(path);
            assert.deepEqual([rowsOfTab(gone, 'tab', ROLLED_BACK), rowsOfTab(gone, 'lane', ROLLED_BACK), rowsOfTab(gone, 'tab_host', ROLLED_BACK)], [[], [], []]);
            view.views.writeTab(record);
            const kept = dumpOf(path);
            assert.deepEqual([rowsOfTab(kept, 'tab', ROLLED_BACK).length, rowsOfTab(kept, 'lane', ROLLED_BACK).length, rowsOfTab(kept, 'tab_host', ROLLED_BACK).length], [1, 1, 1]);
        } finally {
            store.close();
        }
    });

    test('an engine write for a new tab claims it for the host that shows it', () => {
        fresh('engine-claims');
        try {
            const router = new HostRouter();
            router.attach([stubHost('terminal', boardHolding('w1:t5')), stubHost('desktop', boardHolding(ON_DESKTOP_BOARD))]);
            const owned = ownedStore(store, ownerForOf(store.tabHosts, router, 'terminal'));
            for (const tab of [ON_DESKTOP_BOARD, 'w1:t5', 'w9:t9']) {
                owned.records.beginRun(tabId(tab), textOf('fake'), instant(7000));
            }
            assert.equal(store.tabHosts.ownerOf(tabId(ON_DESKTOP_BOARD)), 'desktop');
            assert.equal(store.tabHosts.ownerOf(tabId('w1:t5')), 'terminal');
            assert.equal(store.tabHosts.ownerOf(tabId('w9:t9')), 'terminal');
        } finally {
            store.close();
        }
    });

    test('after a run only desktop-owned tabs are published', () => {
        fresh('published');
        try {
            seedTab(store, { tab: 'w1:t1', pane: 'w1:p1', host: 'terminal' });
            seedTab(store, { tab: DESK, pane: DESK_PANE, host: 'desktop' });
            const published: string[] = [];
            const spy: DesktopServing = { publish: (tab) => { published.push(tab); }, close: () => undefined };
            const gate = new DesktopGate(store.tabHosts);
            gate.serve(spy);
            const router = new HostRouter();
            const owned = ownedStore(store, ownerForOf(store.tabHosts, router, 'terminal'));
            const shared = sharedStore({ owned, opened: store, gate, terminal: 'present' });
            const run = (tab: string): void => {
                recordOps(shared, { scope: tabId(tab), at: instant(9000), cause: 'requested', backend: textOf('fake'), language: textOf('en'), costUsd: usdOf(0), error: null, sessions: [cursor(tab === DESK ? DESK_PANE : 'w1:p1')], tasks: [{ id: textOf('t1'), name: textOf('again'), sessions: [paneIdOf(tab === DESK ? DESK_PANE : 'w1:p1')] }], ops: [] });
            };
            run('w1:t1');
            run(DESK);
            assert.deepEqual(published, [DESK]);
            published.length = 0;
            gate.close();
            run('w1:t1');
            run(DESK);
            assert.deepEqual(published, []);
        } finally {
            store.close();
        }
    });

    test('only the terminal host reads or writes tab_visibility, in a two-host and in a desktop-only daemon', () => {
        fresh('visibility');
        try {
            seedTab(store, { tab: 'w1:t1', pane: 'w1:p1', host: 'terminal' });
            seedTab(store, { tab: DESK, pane: DESK_PANE, host: 'desktop' });
            store.visibility.writeHidden({ all: allHiddenOf(false), hidden: [textOf('w1:t1')], shown: [] });
            const was = dumpOf(path);
            assert.ok((was.tables['tab_visibility'] ?? []).length > 0);
            const change = { all: allHiddenOf(false), hidden: [textOf(DESK)], shown: [textOf('w1:t1')] };
            const allHidden = { all: allHiddenOf(true), hidden: [], shown: [] };
            const both = stageHosts(store, { names: ['terminal', 'desktop'], storeHost: 'terminal' });
            const desktopOnly = stageHosts(store, { names: ['desktop'], storeHost: 'terminal' });
            const desktopViews = [hostView(both.shared, store, 'desktop'), hostView(desktopOnly.shared, store, 'desktop'), desktopOnly.shared];
            for (const view of desktopViews) {
                assert.deepEqual(view.visibility.readHidden(), allHidden);
                view.visibility.writeHidden(change);
            }
            assert.deepEqual(sameRows(was, dumpOf(path), ['tab_visibility']), []);
            const terminal = hostView(both.shared, store, 'terminal');
            assert.deepEqual(terminal.visibility.readHidden(), { all: allHiddenOf(false), hidden: [textOf('w1:t1')], shown: [] });
            terminal.visibility.writeHidden(change);
            assert.notDeepEqual(sameRows(was, dumpOf(path), ['tab_visibility']), []);
        } finally {
            store.close();
        }
    });

    test('TAB_RECAP_HOSTS=desktop alone keeps an existing desktop store\'s tabs on the desktop host, which publishes them', () => {
        fresh('hosts-desktop');
        const was = { hosts: process.env['TAB_RECAP_HOSTS'], frontend: process.env['TAB_RECAP_FRONTEND'] };
        try {
            seedTab(store, { tab: DESK, pane: DESK_PANE, host: null });
            assert.equal(store.tabHosts.ownerOf(tabId(DESK)), null);
            process.env['TAB_RECAP_HOSTS'] = 'desktop';
            delete process.env['TAB_RECAP_FRONTEND'];
            const logged: string[] = [];
            const names = hostsSetting((line) => { logged.push(line); });
            const staged = stageHosts(store, { names, storeHost: storeHostOf(names) });
            assert.deepEqual(logged, []);
            assert.equal(store.tabHosts.ownerOf(tabId(DESK)), 'desktop');
            const lanes = hostView(staged.shared, store, 'desktop').views.liveLanes();
            assert.ok(lanes.kind === 'read');
            assert.deepEqual(lanes.lanes.map((lane) => lane.tab), [DESK]);
            const published: string[] = [];
            const gate = new DesktopGate(store.tabHosts);
            gate.serve({ publish: (tab) => { published.push(tab); }, close: () => undefined });
            const shared = sharedStore({ owned: staged.owned, opened: store, gate, terminal: 'absent' });
            recordOps(shared, { scope: tabId(DESK), at: instant(9000), cause: 'requested', backend: textOf('fake'), language: textOf('en'), costUsd: usdOf(0), error: null, sessions: [cursor(DESK_PANE)], tasks: [{ id: textOf('t1'), name: textOf('again'), sessions: [paneIdOf(DESK_PANE)] }], ops: [] });
            assert.deepEqual(published, [DESK]);
            gate.close();
        } finally {
            for (const [key, value] of [['TAB_RECAP_HOSTS', was.hosts], ['TAB_RECAP_FRONTEND', was.frontend]] as const) {
                if (value === undefined) { delete process.env[key]; } else { process.env[key] = value; }
            }
            store.close();
        }
    });

    test('a second claim never changes the owner', () => {
        fresh('second-claim');
        try {
            store.views.writeTab(viewRecord({ tab: 'w1:t1', column: null, at: 1000, lanes: [] }));
            const tab = tabId('w1:t1');
            store.tabHosts.claim(tab, 'terminal');
            assert.equal(store.tabHosts.ownerOf(tab), 'terminal');
            store.tabHosts.claim(tab, 'desktop');
            assert.equal(store.tabHosts.ownerOf(tab), 'terminal');
            store.tabHosts.claimUnowned('desktop');
            assert.equal(store.tabHosts.ownerOf(tab), 'terminal');
            assert.deepEqual(dumpOf(path).tables['tab_host'], [JSON.stringify([['tab_id', 'w1:t1'], ['host', 'terminal']])]);
        } finally {
            store.close();
        }
    });
});

