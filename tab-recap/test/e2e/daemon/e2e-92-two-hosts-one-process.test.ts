import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { Database } from 'bun:sqlite';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Method } from '@stateforge-labs/herdr-sdk';
import { createFakeHerdr, type FakeHerdr } from '@stateforge-labs/herdr-sdk/test-kit';
import { FakeHcCore } from '@stateforge-labs/herdr-sdk/core/test-kit';
import { instant, must, parseCount, parseDirectory, textOf } from '@stateforge-labs/session-ledger';
import { openStoreAt, type Store } from '#src/adapters/db/database.ts';
import { SystemClock } from '#src/adapters/os/system-clock.ts';
import { Hosts, stageHosts, type Staged } from '#src/daemon/hosts.ts';
import { HostRouter, holdsPane, holdsTab } from '#src/daemon/host-router.ts';
import type { Fleet } from '#src/ports/fleet.ts';
import type { RecapHost, RecapHostLive, RecapHostName } from '#src/ports/recap-host.ts';
import { emptyBoard } from '#src/recap/domain/board.ts';
import type { Observation } from '#src/recap/domain/fold.ts';
import { Informer, type InformerHooks } from '#src/recap/application/informer.ts';
import type { FsPath } from '#src/recap/domain/fs-path.ts';
import { DEFAULT_POLICY } from '#src/recap/domain/policy.ts';
import { paneId, tabId } from '#test/support/ids.ts';
import { daemonWorld, type Child, type DaemonWorld } from '../support/daemon-world.ts';
import { columnsWorld, paneOpened, snapshotOf, type ColumnsWorld, type TabSpec } from '../support/columns-world.ts';
import { scriptedModel, type ScriptedModel } from '../support/scripted-model-world.ts';
import { SYSTEM_CLOCK } from '#src/ports/timers.ts';

const DESK = 'tb00000000000000000000000001';
const DESK_PANE = 't19';
const DESK_PID = 4242;
const SESSION = '00000000-0000-4000-8000-0000000000d1';
const WITHIN = 20_000;
const TURNS = readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'replay-claude.jsonl'), 'utf8').split('\n').filter((line) => line !== '');

const AREA = { x: 0, y: 0, width: 189, height: 40 };
const TERMINAL_TAB: TabSpec = { tab: 'w1:t1', area: AREA, panes: [{ id: 'w1:p1', agent: 'claude', tab: 'w1:t1', rect: AREA }], splits: [] };
const TERMINAL_OPENED: TabSpec = {
    tab: 'w1:t1',
    area: AREA,
    panes: [{ id: 'w1:p1', agent: 'claude', tab: 'w1:t1', rect: { x: 0, y: 0, width: 100, height: 40 } }, { id: 'w1:p9', title: 'tab-recap', label: 'Recap', tab: 'w1:t1', rect: { x: 101, y: 0, width: 88, height: 40 } }],
    splits: [{ direction: 'right', ratio: 0.5, rect: AREA }],
};

const nap = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

async function until(ready: () => boolean, what: string, log: () => string = () => ''): Promise<void> {
    const deadline = Date.now() + WITHIN;
    while (!ready() && Date.now() < deadline) {
        await nap(25);
    }
    assert.ok(ready(), `${what}; the log ends: ${log().slice(-800)}`);
}

const deskAgent = (state = 'working'): Record<string, unknown> => ({
    address: DESK_PANE, state: 'live', cwd: '/work', title: 'desk agent', labels: { 'herdr.tab': DESK, 'herdr.space': 'sp1', where: 'S / 1' },
    foreground: { pid: DESK_PID, cwd: '/work', name: 'claude' }, status: { app: 'claude-code', state },
});

function rows(path: string, statement: string, ...values: readonly string[]): readonly Record<string, unknown>[] {
    if (!existsSync(path)) {
        return [];
    }
    const db = new Database(path, { readonly: true });
    try {
        return db.prepare(statement).all(...values).map((row) => Object.assign({}, row));
    } catch {
        return [];
    } finally {
        db.close();
    }
}

const readText = (path: string): string => {
    try {
        return readFileSync(path, 'utf8');
    } catch {
        return '';
    }
};

function seedClaude(home: string): void {
    mkdirSync(join(home, '.claude', 'sessions'), { recursive: true });
    writeFileSync(join(home, '.claude', 'sessions', `${DESK_PID}.json`), JSON.stringify({ pid: DESK_PID, sessionId: SESSION }));
    const project = join(home, '.claude', 'projects', '-work');
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, `${SESSION}.jsonl`), TURNS.slice(0, 4).map((line) => `${line}\n`).join(''));
}

function hook(socket: string, body: Readonly<Record<string, unknown>>): Promise<number> {
    return new Promise((resolve, reject) => {
        const sent = request({ socketPath: socket, method: 'POST', path: '/hook/claude', headers: { host: 'localhost', 'content-type': 'application/json' } }, (response) => {
            response.resume();
            response.on('end', () => { resolve(response.statusCode ?? 0); });
        });
        sent.on('error', reject);
        sent.end(JSON.stringify(body));
    });
}

async function reap(world: DaemonWorld, pid: number): Promise<void> {
    if (!world.alive(pid)) {
        return;
    }
    world.signal(pid, 'SIGTERM');
    await world.awaitGone(pid, { within: WITHIN });
}

async function exitOf(world: DaemonWorld, child: Child): Promise<number> {
    const seen: { code: number | null } = { code: null };
    void child.exited.then((code) => { seen.code = code; return code; });
    const deadline = Date.now() + WITHIN;
    while (seen.code === null && Date.now() < deadline) {
        await world.advance(250);
    }
    assert.notEqual(seen.code, null, `pid ${child.pid} did not exit; the log ends: ${world.log().slice(-800)}`);
    return seen.code ?? -1;
}

let scratch: string;

before(() => {
    scratch = mkdtempSync(join(tmpdir(), 'e2e-92-'));
});

after(() => {
    rmSync(scratch, { recursive: true, force: true });
});

describe('one daemon with both recap hosts', () => {
    let core: FakeHcCore;
    let model: ScriptedModel;
    let world: ColumnsWorld;
    let child: Child;
    let gui: string;
    const db = (): string => join(world.world.stateDir, 'tab-recap.db');
    const deskFile = (): string => join(gui, 'gui', `${DESK}.json`);

    before(async () => {
        core = await FakeHcCore.start();
        core.terminals = [deskAgent()];
        model = scriptedModel();
        model.answer('default', JSON.stringify({ ops: [] }));
        gui = join(scratch, 'g-both');
        world = await columnsWorld({ TAB_RECAP_HOSTS: 'terminal,desktop', HC_SOCKET: core.path, TAB_RECAP_GUI_DIR: gui, TAB_RECAP_HOOKS: 'on', TAB_RECAP_RUN_PACING: 'turn', TAB_RECAP_CUSTOM_CMD: model.command });
        seedClaude(world.world.home);
        world.show(TERMINAL_TAB);
        world.showWhenOpened(TERMINAL_OPENED);
        child = world.world.daemon();
        await world.world.awaitLog(/daemon \d+ up, state in \S+/);
        await world.world.awaitLog(/tab w1:t1: column opened \(/);
        await until(() => readText(join(gui, 'gui', 'index.json')).includes(DESK), 'the desktop host published its tab', () => world.world.log());
    });

    after(async () => {
        await reap(world.world, child.pid);
        await world.close();
        await core.stop();
        model.clean();
    });

    test('one process follows both fakes', { timeout: 30_000 }, () => {
        const index = readText(join(gui, 'gui', 'index.json'));
        assert.ok(index.includes(DESK), index);
        assert.ok(!index.includes('w1:t1'), index);
        assert.ok(!existsSync(join(gui, 'gui', `${encodeURIComponent('w1:t1')}.json`)));
        const opens = world.requests('plugin.pane.open').map((each) => JSON.stringify(each.params));
        assert.ok(opens.some((params) => params.includes('"TAB_RECAP_TAB":"w1:t1"')), opens.join('\n'));
        assert.ok(!opens.some((params) => params.includes(DESK)));
        assert.equal(world.world.pidfile().pid, child.pid);
        assert.equal(world.world.log().match(/daemon \d+ up, state in /g)?.length, 1);
        assert.match(world.world.log(), new RegExp(`daemon ${child.pid} up`));
    });

    test('a hook status for a desktop pane reaches the desktop host', { timeout: 30_000 }, async () => {
        await until(() => rows(db(), 'SELECT status FROM lane WHERE pane = ?', DESK_PANE)[0]?.['status'] === 'working', 'the desktop lane is working', () => world.world.log());
        const cursor = world.world.log().length;
        const code = await hook(join(world.world.stateDir, 'hooks', 'hooks.sock'), { session_id: SESSION, hook_event_name: 'Stop', cwd: '/work' });
        assert.equal(code, 200);
        await until(() => rows(db(), 'SELECT status FROM lane WHERE pane = ?', DESK_PANE)[0]?.['status'] === 'idle', 'the desktop Informer saw status idle', () => world.world.log());
        await world.world.awaitLog(new RegExp(`recap ${DESK}: written in .*\\(turn-ended\\)`), { after: cursor, within: WITHIN });
    });

    test('a refresh request for a desktop tab is served by the desktop host', { timeout: 30_000 }, async () => {
        await until(() => existsSync(deskFile()), 'the desktop file exists');
        const was = statSync(deskFile()).mtimeMs;
        const opens = world.requests('plugin.pane.open').length;
        const cursor = world.world.log().length;
        appendFileSync(join(world.world.home, '.claude', 'projects', '-work', `${SESSION}.jsonl`), TURNS.slice(4, 6).map((line) => `${line}\n`).join(''));
        await nap(20);
        const refreshed = await world.world.desktop(['refresh', DESK], { TAB_RECAP_STATE: join(world.world.stateDir, 'desktop') });
        assert.equal(refreshed.code, 0, refreshed.stderr);
        await world.world.awaitLog(new RegExp(`recap ${DESK}: written in .*\\(requested\\)`), { after: cursor, within: WITHIN });
        await until(() => statSync(deskFile()).mtimeMs > was, 'the desktop file was republished', () => world.world.log());
        assert.equal(world.requests('plugin.pane.open').length, opens);
    });

    test('SIGTERM stops every host', { timeout: 30_000 }, async () => {
        assert.ok(existsSync(join(gui, 'gui', 'api.json')));
        world.world.signal(child.pid, 'SIGTERM');
        assert.equal(await exitOf(world.world, child), 1);
        assert.equal(world.world.log().match(/stopping: closing every column/g)?.length, 2);
        assert.ok(!existsSync(join(gui, 'gui', 'api.json')));
    });
});

describe('herdr disappears and comes back: no terminal tab is closed', () => {
    let world: ColumnsWorld;
    let again: FakeHerdr | null = null;
    let child: Child;
    const db = (): string => join(world.world.stateDir, 'tab-recap.db');
    const counts = (): string => JSON.stringify([rows(db(), 'SELECT count(*) AS n FROM closed_lane'), rows(db(), 'SELECT count(*) AS n FROM chapter')]);

    before(async () => {
        world = await columnsWorld({ TAB_RECAP_HOSTS: 'terminal,desktop', HC_SOCKET: join(scratch, 'hc-absent.sock'), TAB_RECAP_GUI_DIR: join(scratch, 'g-blind') });
        world.show(TERMINAL_TAB);
        world.showWhenOpened(TERMINAL_OPENED);
        child = world.world.daemon();
        await world.world.awaitLog(/daemon \d+ up, state in \S+/);
        await world.world.awaitLog(/tab w1:t1: column opened \(/);
    });

    after(async () => {
        await reap(world.world, child.pid);
        await again?.stop();
        await world.close();
    });

    test('the terminal host goes blind, writes no closure, and reopens the column', { timeout: 60_000 }, async () => {
        await world.quiet();
        const start = counts();
        const path = world.world.herdr.path;
        const cursor = world.world.log().length;
        await world.world.herdr.stop();
        await world.world.awaitLog(/blind at /, { after: cursor });
        await nap(3_000);
        assert.equal(counts(), start);
        const fresh = await createFakeHerdr({ socketPath: path });
        again = fresh;
        fresh.reply(Method.SessionSnapshot, snapshotOf([TERMINAL_TAB]) as never);
        fresh.reply(Method.PluginPaneOpen, paneOpened('w1:p9') as never);
        fresh.reply(Method.PaneResize, { type: 'ok' } as never);
        fresh.reply(Method.PaneClose, { type: 'ok' } as never);
        await until(() => fresh.requests().some((each) => each.method === 'plugin.pane.open'), 'the column was reopened', () => world.world.log());
        await nap(1_500);
        assert.equal(counts(), start);
    });
});

describe('the old desktop setting and the GUI folder', () => {
    let core: FakeHcCore;
    let world: DaemonWorld;
    const children: Child[] = [];

    before(async () => {
        core = await FakeHcCore.start();
        core.terminals = [deskAgent()];
    });

    after(async () => {
        for (const each of children) {
            await reap(world, each.pid);
        }
        await world.close();
        await core.stop();
    });

    test('TAB_RECAP_FRONTEND=gui still means the desktop host only', { timeout: 30_000 }, async () => {
        const desktop = join(scratch, 'desktop');
        mkdirSync(desktop, { recursive: true });
        world = await daemonWorld({ env: { TAB_RECAP_FRONTEND: 'gui', TAB_RECAP_STATE: desktop, HC_SOCKET: core.path }, paced: true });
        children.push(world.daemon());
        await world.awaitLog(/daemon \d+ up, state in \S+/);
        await until(() => readText(join(desktop, 'gui', 'index.json')).includes(DESK), 'the GUI is in the desktop folder', () => world.log());
        assert.deepEqual(world.herdr.requests(), []);
        assert.equal(world.log().match(/TAB_RECAP_FRONTEND=gui is deprecated: use TAB_RECAP_HOSTS=desktop/g)?.length, 1);
        assert.equal(world.stateDir, desktop);
        assert.ok(!existsSync(join(dirname(world.home), 'state', 'gui')));
        await reap(world, children[0]?.pid ?? -1);
    });

    test('TAB_RECAP_GUI_DIR moves only the GUI tree', { timeout: 30_000 }, async () => {
        const moved = join(scratch, 'g-moved');
        const other = await daemonWorld({ env: { TAB_RECAP_HOSTS: 'desktop', TAB_RECAP_GUI_DIR: moved, HC_SOCKET: core.path }, paced: true });
        try {
            other.daemon();
            await other.awaitLog(/daemon \d+ up, state in \S+/);
            await until(() => existsSync(join(moved, 'gui', 'index.json')), 'the GUI is in the moved folder', () => other.log());
            assert.ok(!existsSync(join(other.stateDir, 'gui')));
            assert.ok(existsSync(join(other.stateDir, 'tab-recap.db')));
        } finally {
            await other.close();
        }
    });

    test('a TAB_RECAP_HOSTS that names no host is logged once and the daemon follows the terminal host only', { timeout: 30_000 }, async () => {
        const typo = await daemonWorld({ env: { TAB_RECAP_HOSTS: 'terminal,desktopx', HC_SOCKET: core.path }, paced: true });
        try {
            typo.daemon();
            await typo.awaitLog(/daemon \d+ up, state in \S+/);
            assert.equal(typo.log().match(/TAB_RECAP_HOSTS=terminal,desktopx is not terminal, desktop or terminal,desktop, so it is ignored/g)?.length, 1);
            assert.ok(!existsSync(join(typo.stateDir, 'gui')));
        } finally {
            await typo.close();
        }
    });
});

const CART = 'Add a cart to the shop';

describe('SIGTERM on the default desktop daemon flushes a waiting recap to its GUI file', () => {
    let core: FakeHcCore;
    let model: ScriptedModel;
    let world: DaemonWorld;
    let child: Child;
    const db = (): string => join(world.stateDir, 'tab-recap.db');
    const deskFile = (): string => join(world.stateDir, 'gui', `${DESK}.json`);

    before(async () => {
        core = await FakeHcCore.start();
        core.terminals = [deskAgent()];
        model = scriptedModel();
        model.answer('default', JSON.stringify({ ops: [{ op: 'add', section: 'goal', text: CART, anchor: CART }] }));
        world = await daemonWorld({ env: { TAB_RECAP_FRONTEND: 'gui', HC_SOCKET: core.path, TAB_RECAP_HOOKS: 'on', TAB_RECAP_CUSTOM_CMD: model.command }, paced: true });
        seedClaude(world.home);
        child = world.daemon();
        await world.awaitLog(/daemon \d+ up, state in \S+/);
        await until(() => readText(join(world.stateDir, 'gui', 'index.json')).includes(DESK), 'the desktop host published its tab', () => world.log());
        await until(() => rows(db(), 'SELECT status FROM lane WHERE pane = ?', DESK_PANE)[0]?.['status'] === 'working', 'the desktop lane is working', () => world.log());
        await until(() => core.seen.filter((each) => each.method === 'events.subscribe').length >= 2 && core.open === 2, 'the daemon closed its first core subscription for the one that follows the desk lane', () => world.log());
    });

    after(async () => {
        await reap(world, child.pid);
        await world.close();
        await core.stop();
        model.clean();
    });

    test('the run waiting for quiet is written at shutdown and reaches gui/<tab>.json before the daemon exits', { timeout: 30_000 }, async () => {
        assert.equal(await hook(join(world.stateDir, 'hooks', 'hooks.sock'), { session_id: SESSION, hook_event_name: 'Stop', cwd: '/work' }), 200);
        await until(() => rows(db(), 'SELECT status FROM lane WHERE pane = ?', DESK_PANE)[0]?.['status'] === 'idle', 'the desktop Informer saw status idle', () => world.log());
        assert.deepEqual(model.calls(), []);
        assert.ok(!readText(deskFile()).includes(CART), readText(deskFile()));
        const cursor = world.log().length;
        world.signal(child.pid, 'SIGTERM');
        assert.equal(await exitOf(world, child), 1);
        assert.equal(world.pidfile().pid, null, 'the stopped daemon released daemon.pid');
        assert.match(world.log().slice(cursor), new RegExp(`recap ${DESK}: written in `));
        assert.ok(readText(deskFile()).includes(CART), `${readText(deskFile())}\n${world.log().slice(cursor)}`);
    });
});

const QUIET: InformerHooks = { onIntents: () => Promise.resolve(), onBlind: () => undefined, onUnknownKind: () => undefined, onBeat: () => undefined, sessionIdentity: () => null };

describe('in-process recap hosts', () => {
    const saved = new Map<string, string | undefined>();
    let herdr: FakeHerdr;
    let core: FakeHcCore;
    let store: Store;
    let hosts: Hosts;
    let router: HostRouter;
    let root: string;
    const pinned = (): Record<string, string> => ({ HERDR_SOCKET_PATH: join(root, 'h.sock'), HERDR_SOCKET: join(root, 'h.sock'), HC_SOCKET: join(root, 'hc-absent.sock'), XDG_RUNTIME_DIR: join(root, 'run'), HOME: join(root, 'home'), TAB_RECAP_STATE: join(root, 'state'), TAB_RECAP_GUI_DIR: join(root, 'g') });
    const herdrReads = (): readonly string[] => herdr.requests().filter((each) => each.method === 'pane.read').map((each) => JSON.stringify(each.params));
    const coreReads = (): readonly string[] => core.seen.filter((each) => each.method === 'terminal.read').map((each) => JSON.stringify(each.params));
    const coreSubscribes = (): number => core.seen.filter((each) => each.method === 'events.subscribe').length;

    before(async () => {
        root = mkdtempSync(join(scratch, 'in-process-'));
        for (const directory of ['run', 'home', 'state', 'g']) {
            mkdirSync(join(root, directory), { recursive: true });
        }
        for (const [key, value] of Object.entries(pinned())) {
            saved.set(key, process.env[key]);
            process.env[key] = value;
        }
        herdr = await createFakeHerdr({ socketPath: join(root, 'h.sock') });
        herdr.reply(Method.SessionSnapshot, snapshotOf([TERMINAL_TAB]) as never);
        core = await FakeHcCore.start();
        core.terminals = [deskAgent()];
        const opened = openStoreAt(join(root, 'state', 'tab-recap.db') as FsPath);
        assert.equal(opened.kind, 'ready');
        store = opened;
        const staged = stageHosts(store, { names: ['terminal', 'desktop'], storeHost: 'terminal' });
        router = staged.router;
        hosts = staged.hosts({
            root: must(parseDirectory(root)),
            time: { clock: SYSTEM_CLOCK },
            informerFor: (fleet) => new Informer(fleet, new SystemClock(), DEFAULT_POLICY, QUIET),
            log: () => undefined,
            flush: () => Promise.resolve(),
            desktop: { path: core.path, claudeHome: must(parseDirectory(join(root, 'home', '.claude'))) },
        });
        await hosts.start();
        await until(() => router.hostOfPane(paneId('w1:p1')) !== null && router.hostOfPane(paneId(DESK_PANE)) !== null, 'both boards hold their pane');
    });

    after(async () => {
        await hosts.stop();
        store.close();
        await herdr.stop();
        await core.stop();
        for (const [key, value] of saved) {
            if (value === undefined) {
                delete process.env[key];
            } else {
                process.env[key] = value;
            }
        }
    });

    test('pane calls go to the host whose board holds the pane', { timeout: 30_000 }, async () => {
        const lines = must(parseCount(5));
        await router.fleet.readScreen(paneId('w1:p1'), lines);
        assert.equal(herdrReads().length, 1);
        assert.ok(herdrReads()[0]?.includes('"pane_id":"w1:p1"'));
        assert.deepEqual(coreReads(), []);
        const desk = await router.fleet.readScreen(paneId(DESK_PANE), lines);
        assert.equal(desk.kind, 'screen');
        assert.equal(coreReads().length, 1);
        assert.ok(coreReads()[0]?.includes(DESK_PANE));
        assert.equal(herdrReads().length, 1);
        const unknownPane = await router.fleet.readScreen(paneId('zz9'), lines);
        assert.ok(unknownPane.kind === 'unknown');
        assert.equal(unknownPane.why.why, 'unreachable');
        assert.match(JSON.stringify(unknownPane.why), /no recap host shows this pane/);
        assert.equal(herdrReads().length, 1);
        assert.equal(coreReads().length, 1);
    });

    test('stopping one host leaves the other running, starting it again resubscribes', { timeout: 30_000 }, async () => {
        const subscribed = coreSubscribes();
        assert.ok(subscribed >= 1);
        await hosts.stop('desktop');
        assert.equal(router.hostOfPane(paneId(DESK_PANE)), null);
        assert.equal(router.named('desktop'), null);
        assert.notEqual(router.named('terminal'), null);
        const lane = (): string | undefined => router.informerOf('terminal')?.current.lanes.get(paneId('w1:p1'))?.status;
        const was = lane();
        const next = was === 'working' ? 'idle' : 'working';
        herdr.push({ event: 'pane.agent_status_changed', data: { pane_id: 'w1:p1', agent_status: next } });
        await until(() => lane() === next, `the terminal host processed the lane event (${String(was)} -> ${next})`);
        assert.equal(coreSubscribes(), subscribed);
        await hosts.start('desktop');
        await until(() => coreSubscribes() > subscribed, 'the desktop host subscribed again');
        await until(() => router.hostOfPane(paneId(DESK_PANE)) !== null, 'the desktop board holds its pane again');
    });

    test('halted hosts keep their last board until they are released, as a stopped Informer did', { timeout: 30_000 }, async () => {
        await hosts.halt();
        assert.ok(router.current.lanes.has(paneId('w1:p1')));
        assert.ok(router.current.lanes.has(paneId(DESK_PANE)));
        assert.notEqual(router.hostOfPane(paneId(DESK_PANE)), null);
        await hosts.release();
        assert.equal(router.current.lanes.size, 0);
        assert.equal(router.named('desktop'), null);
    });
});

describe('a hook names a desktop agent before herdr-core shows it', () => {
    const NEW_TAB = 'tb00000000000000000000000002';
    const NEW_PANE = 't2b';
    const saved = new Map<string, string | undefined>();
    let herdr: FakeHerdr;
    let core: FakeHcCore;
    let store: Store;
    let staged: Staged;
    let hosts: Hosts;
    let root: string;
    const newAgent = (): Record<string, unknown> => ({ ...deskAgent(), address: NEW_PANE, labels: { 'herdr.tab': NEW_TAB, 'herdr.space': 'sp1', where: 'S / 2' } });
    const holds = (name: RecapHostName): boolean => {
        const board = staged.router.informerOf(name)?.current;
        return board !== undefined && (holdsPane(board, paneId(NEW_PANE)) === 'present' || holdsTab(board, tabId(NEW_TAB)) === 'present');
    };

    before(async () => {
        root = mkdtempSync(join(scratch, 'early-hook-'));
        for (const directory of ['run', 'home', 'state', 'g']) {
            mkdirSync(join(root, directory), { recursive: true });
        }
        const pinned = { HERDR_SOCKET_PATH: join(root, 'h.sock'), HERDR_SOCKET: join(root, 'h.sock'), HC_SOCKET: join(root, 'hc-absent.sock'), XDG_RUNTIME_DIR: join(root, 'run'), HOME: join(root, 'home'), TAB_RECAP_STATE: join(root, 'state'), TAB_RECAP_GUI_DIR: join(root, 'g') };
        for (const [key, value] of Object.entries(pinned)) {
            saved.set(key, process.env[key]);
            process.env[key] = value;
        }
        herdr = await createFakeHerdr({ socketPath: join(root, 'h.sock') });
        herdr.reply(Method.SessionSnapshot, snapshotOf([TERMINAL_TAB]) as never);
        core = await FakeHcCore.start();
        core.terminals = [deskAgent()];
        const opened = openStoreAt(join(root, 'state', 'tab-recap.db') as FsPath);
        assert.equal(opened.kind, 'ready');
        store = opened;
        staged = stageHosts(store, { names: ['terminal', 'desktop'], storeHost: 'terminal' });
        hosts = staged.hosts({
            root: must(parseDirectory(root)),
            time: { clock: SYSTEM_CLOCK },
            informerFor: (fleet) => new Informer(fleet, new SystemClock(), DEFAULT_POLICY, QUIET),
            log: () => undefined,
            flush: () => Promise.resolve(),
            desktop: { path: core.path, claudeHome: must(parseDirectory(join(root, 'home', '.claude'))) },
        });
        await hosts.start();
        await until(() => staged.router.hostOfPane(paneId('w1:p1')) !== null && staged.router.hostOfPane(paneId(DESK_PANE)) !== null, 'both boards hold their pane');
    });

    after(async () => {
        await hosts.stop();
        store.close();
        await herdr.stop();
        await core.stop();
        for (const [key, value] of saved) {
            if (value === undefined) {
                delete process.env[key];
            } else {
                process.env[key] = value;
            }
        }
    });

    test('the terminal host never shows the desktop pane, the desktop host does once it seeds, and no tab_host row says terminal', { timeout: 30_000 }, async () => {
        const lane = { paneId: textOf(NEW_PANE), tabId: textOf(NEW_TAB), workspaceId: textOf('sp1'), agent: textOf('claude'), status: textOf('working') };
        staged.router.push({ kind: 'detected', lane });
        await nap(300);
        assert.equal(holds('terminal'), false);
        assert.notEqual(staged.router.hostOfTab(tabId(NEW_TAB)), 'terminal');
        assert.notEqual(staged.router.hostOfPane(paneId(NEW_PANE))?.host.name, 'terminal');
        staged.owned.records.beginRun(tabId(NEW_TAB), textOf('fake'), instant(7000));
        core.terminals = [deskAgent(), newAgent()];
        core.event('created', NEW_PANE, newAgent());
        await until(() => holds('desktop'), 'the desktop board holds the new pane');
        assert.equal(staged.router.hostOfPane(paneId(NEW_PANE))?.host.name, 'desktop');
        assert.equal(holds('terminal'), false);
        assert.notEqual(store.tabHosts.ownerOf(tabId(NEW_TAB)), 'terminal');
    });
});

class BootingHost implements RecapHost {
    readonly name: RecapHostName;
    readonly seen: Observation[] = [];
    private running: RecapHostLive | null = null;

    constructor(name: RecapHostName) {
        this.name = name;
    }

    readonly session = (): Promise<null> => Promise.resolve(null);

    fleet(): Fleet {
        return {} as Fleet;
    }

    live(): RecapHostLive | null {
        return this.running;
    }

    start(): Promise<void> {
        const informer = { current: emptyBoard(), push: (observation: Observation): void => { this.seen.push(observation); } } as unknown as Informer;
        this.running = { fleet: {} as Fleet, informer };
        return Promise.resolve();
    }

    halt(): Promise<void> {
        return Promise.resolve();
    }

    release(): Promise<void> {
        this.running = null;
        return Promise.resolve();
    }

    stop(): Promise<void> {
        return this.release();
    }

    stopping(): Promise<void> {
        return Promise.resolve();
    }
}

describe('requests that arrive before a recap host has started', () => {
    test('a refresh, a visibility change and a slot observation reach the host once it starts', async () => {
        const router = new HostRouter();
        const terminal = new BootingHost('terminal');
        const desktop = new BootingHost('desktop');
        const hosts = new Hosts(router, [terminal, desktop]);
        const refresh: Observation = { kind: 'requested', tab: tabId('w1:t1') };
        const deskRefresh: Observation = { kind: 'requested', tab: tabId(DESK) };
        const hide: Observation = { kind: 'visibility', target: 'all', hidden: 'toggle' };
        const observed: Observation = { kind: 'requested', tab: tabId('w1:t2') };
        router.pushTo('terminal', refresh);
        router.pushTo('desktop', deskRefresh);
        router.pushTo('terminal', hide);
        router.push(observed);
        assert.deepEqual([terminal.seen, desktop.seen], [[], []]);
        await hosts.start();
        assert.deepEqual(terminal.seen, [refresh, hide, observed]);
        assert.deepEqual(desktop.seen, [deskRefresh]);
    });

    test('a host that is stopped gets what arrived meanwhile when it starts again, the other host gets nothing twice', async () => {
        const router = new HostRouter();
        const terminal = new BootingHost('terminal');
        const desktop = new BootingHost('desktop');
        const hosts = new Hosts(router, [terminal, desktop]);
        await hosts.start();
        await hosts.stop('desktop');
        const deskRefresh: Observation = { kind: 'requested', tab: tabId(DESK) };
        router.pushTo('desktop', deskRefresh);
        await hosts.start('desktop');
        assert.deepEqual(desktop.seen, [deskRefresh]);
        assert.deepEqual(terminal.seen, []);
    });

    test('a request for a host this daemon does not follow is not kept', async () => {
        const router = new HostRouter();
        const desktop = new BootingHost('desktop');
        const hosts = new Hosts(router, [desktop]);
        router.pushTo('terminal', { kind: 'visibility', target: 'all', hidden: 'toggle' });
        await hosts.start();
        assert.deepEqual(desktop.seen, []);
    });

    test('with one recap host, a pane its board does not hold yet asks that host for its session; with two, no host answers', async () => {
        const sole = new HostRouter();
        sole.attach([new BootingHost('desktop')]);
        assert.equal(await sole.session(paneId(DESK_PANE)), null);
        const both = new HostRouter();
        both.attach([new BootingHost('terminal'), new BootingHost('desktop')]);
        assert.match(JSON.stringify(await both.session(paneId(DESK_PANE))), /no recap host shows this pane/);
    });
});

describe('an observation for a host that has not started yet waits for that host', () => {
    test('a terminal-shaped id is held for the terminal and never reaches the running desktop host', async () => {
        const router = new HostRouter();
        const terminal = new BootingHost('terminal');
        const desktop = new BootingHost('desktop');
        const hosts = new Hosts(router, [terminal, desktop]);
        await hosts.start('desktop');
        const refresh: Observation = { kind: 'requested', tab: tabId('w1:t5') };
        const detected: Observation = { kind: 'detected', lane: { paneId: textOf('w1:p5'), tabId: textOf('w1:t5'), workspaceId: textOf('w1'), agent: textOf('claude'), status: textOf('working') } };
        router.push(refresh);
        router.push(detected);
        assert.deepEqual([terminal.seen, desktop.seen], [[], []]);
        await hosts.start('terminal');
        assert.deepEqual(terminal.seen, [refresh, detected]);
        assert.deepEqual(desktop.seen, []);
    });

    test('herdr ids with letters, such as w2Q:tA and w2Q:pB, are terminal-shaped too and never reach the running desktop host', async () => {
        const router = new HostRouter();
        const terminal = new BootingHost('terminal');
        const desktop = new BootingHost('desktop');
        const hosts = new Hosts(router, [terminal, desktop]);
        await hosts.start('desktop');
        const refresh: Observation = { kind: 'requested', tab: tabId('w2Q:tA') };
        const detected: Observation = { kind: 'detected', lane: { paneId: textOf('w2Q:pB'), tabId: textOf('w2Q:tA'), workspaceId: textOf('w2Q'), agent: textOf('claude'), status: textOf('working') } };
        router.push(refresh);
        router.push(detected);
        assert.deepEqual([terminal.seen, desktop.seen], [[], []]);
        await hosts.start('terminal');
        assert.deepEqual(terminal.seen, [refresh, detected]);
        assert.deepEqual(desktop.seen, []);
    });
});
