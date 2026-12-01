import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Method, PROTOCOL } from '@stateforge-labs/herdr-sdk';
import { FakeHcCore } from '@stateforge-labs/herdr-sdk/core/test-kit';
import { scratchDir } from '#test/db/support.ts';
import { PANE, SESSION, TAB, recapDaemonWorld, type RecapDaemonWorld } from '../support/recap-daemon-world.ts';
import { inProcessPane } from '../support/view-world.ts';

const SCOPE = `ss:claude:${SESSION}`;
const DESK = 'tb00000000000000000000000000000109';
const DESK_TWO = 'tb00000000000000000000000000000110';
const QUIET_MS = 1_500;

const FIRST = { ops: [
    { op: 'add', section: 'goal', text: 'Add a cart to the shop', anchor: 'Add a cart to the shop' },
    { op: 'add', section: 'needs', text: 'Owner confirms the cart currency', anchor: 'Add a cart to the shop' },
    { op: 'add', section: 'next', text: 'Write the cart unit tests', anchor: 'Add a cart to the shop' },
] };
const SECOND = { ops: [
    { op: 'add', section: 'decisions', text: 'Store carts in SQLite', why: 'no server is wanted', anchor: 'Use SQLite for it, no server' },
    { op: 'add', section: 'needs', text: 'Owner picks where the SQLite file lives', anchor: 'Use SQLite for it, no server' },
    { op: 'add', section: 'next', text: 'Migrate old carts into SQLite', anchor: 'Use SQLite for it, no server' },
] };
const THIRD = { ops: [{ op: 'add', section: 'now', text: 'Adding totals in src/totals.ts', anchor: 'also add totals' }] };
const FACTS = [...FIRST.ops, ...SECOND.ops].map((op) => op.text);

interface Document { readonly tasks: readonly { readonly id: string; readonly facts: readonly { readonly text: string }[] }[] }

const nap = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

const deskAgent = (address: string, tab: string, pid: number, state = 'idle'): Record<string, unknown> => ({
    address, state: 'live', cwd: '/work', title: 'desk agent', labels: { 'herdr.tab': tab, 'herdr.space': 'sp1', where: 'S / 1' },
    foreground: { pid, cwd: '/work', name: 'claude' }, status: { app: 'claude-code', state },
});

const statusOf = (state: string): Record<string, unknown> => ({ records: {}, reported: true, status: { app: 'claude-code', state } });

function claudeOwns(home: string, pid: number): void {
    mkdirSync(join(home, '.claude', 'sessions'), { recursive: true });
    writeFileSync(join(home, '.claude', 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId: SESSION }));
}

const readText = (path: string): string => {
    try {
        return readFileSync(path, 'utf8');
    } catch {
        return '';
    }
};

const tasksIn = (text: string): number => (text === '' ? 0 : (JSON.parse(text) as Document).tasks.length);

const factsIn = (text: string): readonly string[] => (text === '' ? [] : (JSON.parse(text) as Document).tasks.flatMap((task) => task.facts.map((fact) => fact.text)));

function watchFile(path: string): { readonly seen: string[]; stop(): void } {
    const seen: string[] = [];
    const state = { on: true };
    void (async (): Promise<void> => {
        while (state.on) {
            const text = readText(path);
            if (text !== '' && text !== seen.at(-1)) {
                seen.push(text);
            }
            await nap(2);
        }
    })();
    return { seen, stop: () => { state.on = false; } };
}

const openScopeFacts = (world: RecapDaemonWorld): number => Number(world.rows(`SELECT count(*) AS n FROM fact WHERE tab_id = '${SCOPE}' AND state = 'open'`)[0]?.['n'] ?? 0);

describe('a new herdr-app view of a followed session', () => {
    let core: FakeHcCore;
    let world: RecapDaemonWorld;
    let root: string;
    const gui = (): string => join(root, 'g');
    const fileOf = (tab: string): string => join(gui(), 'gui', `${tab}.json`);
    const calls = (): number => world.model.calls().length;
    const terminals: Record<string, unknown>[] = [];

    before(async () => {
        root = scratchDir('e2e-109');
        core = await FakeHcCore.start();
        core.terminals = terminals;
        world = await recapDaemonWorld({ TAB_RECAP_HOSTS: 'terminal,desktop', HC_SOCKET: core.path, TAB_RECAP_GUI_DIR: gui(), TAB_RECAP_HOOKS: 'off', TAB_RECAP_RUN_PACING: 'turn', TAB_RECAP_SESSION_SCOPES: 'on' });
        world.model.answer(1, JSON.stringify(FIRST));
        world.model.answer(2, JSON.stringify(SECOND));
        world.model.answer(3, JSON.stringify(THIRD));
        world.model.answer('default', JSON.stringify({ ops: [] }));
        world.announce();
        await world.start();
        await world.world.awaitLog(/session scopes: on/);
        world.turn();
        await world.until(() => (openScopeFacts(world) === 3 ? true : undefined), 'the first turn wrote the scope');
        world.turn();
        await world.until(() => (openScopeFacts(world) === 6 ? true : undefined), 'the second turn wrote the scope');
    });

    after(async () => {
        await world.close();
        await core.stop();
        rmSync(root, { recursive: true, force: true });
    });

    test('a new herdr-app view of a followed session shows its open set at appearance', { timeout: 30_000 }, async () => {
        const was = calls();
        const watched = watchFile(fileOf(DESK));
        claudeOwns(world.world.home, 4242);
        terminals.push(deskAgent('t19', DESK, 4242));
        core.event('created', 't19', deskAgent('t19', DESK, 4242));
        await world.until(() => (watched.seen.some((one) => tasksIn(one) > 0) ? true : undefined), 'the desktop view was published with the scope\'s tasks');
        await nap(QUIET_MS);
        watched.stop();
        const listing = watched.seen.find((one) => tasksIn(one) > 0) ?? '';
        assert.deepEqual([...factsIn(listing)].toSorted(), [...FACTS].toSorted(), 'the first document that lists a task lists the scope\'s six facts');
        assert.ok(watched.seen.slice(watched.seen.indexOf(listing)).every((one) => factsIn(one).length === FACTS.length), 'no later document loses them');
        assert.equal(calls(), was, 'no writer call after the appearance');
        assert.deepEqual(world.rows(`SELECT pane FROM transcript WHERE tab_id = '${DESK}'`), [], 'the desktop view has no transcript row');
        assert.deepEqual(world.rows(`SELECT id FROM tab WHERE id IN ('${TAB}', '${DESK}') AND id IN (SELECT tab_id FROM run)`), []);
    });

    test('a write in the scope republishes every desktop view', { timeout: 30_000 }, async () => {
        claudeOwns(world.world.home, 4343);
        terminals.push(deskAgent('t20', DESK_TWO, 4343));
        core.event('created', 't20', deskAgent('t20', DESK_TWO, 4343));
        await world.until(() => (factsIn(readText(fileOf(DESK_TWO))).length === 6 ? true : undefined), 'the second desktop view was published');
        await nap(QUIET_MS);
        world.grow(1);
        const refreshed = await world.world.desktop(['refresh', DESK], { TAB_RECAP_STATE: join(world.world.stateDir, 'desktop') });
        assert.equal(refreshed.code, 0, refreshed.stderr);
        for (const tab of [DESK, DESK_TWO]) {
            await world.until(() => (factsIn(readText(fileOf(tab))).includes('Adding totals in src/totals.ts') ? true : undefined), `${tab} shows the new fact`);
        }
        assert.equal(world.rows(`SELECT count(*) AS n FROM run WHERE chapter_id IN (SELECT id FROM chapter WHERE tab_id = '${SCOPE}')`)[0]?.['n'], 3);
    });

    test('the terminal host goes away and the herdr-app view keeps the follow', { timeout: 30_000 }, async () => {
        const was = calls();
        world.world.herdr.push({ event: 'pane_closed', data: { type: 'pane_closed', pane_id: PANE, tab_id: TAB, workspace_id: 'w1' } });
        await nap(QUIET_MS);
        world.grow(1);
        core.event('status', 't20', statusOf('working'));
        core.event('status', 't20', statusOf('idle'));
        await world.until(() => (calls() === was + 1 ? true : undefined), 'one writer call for the turn in herdr-app');
        await nap(QUIET_MS);
        assert.equal(calls(), was + 1);
        assert.match(world.model.calls().at(-1) ?? '', /<tab id="w1:t1" /, 'the prompt still names the view where the scope was first followed');
    });
});

describe('a new TUI view of a session herdr-app follows', () => {
    const MIRROR = 'w9:t1';
    const MIRROR_PANE = 'w9:p1';
    let core: FakeHcCore;
    let world: RecapDaemonWorld;
    let root: string;

    const deskTurn = (): void => {
        world.grow(1);
        core.event('status', 't19', statusOf('working'));
        core.event('status', 't19', statusOf('idle'));
    };

    before(async () => {
        root = scratchDir('e2e-109-mirror');
        core = await FakeHcCore.start();
        world = await recapDaemonWorld({ TAB_RECAP_HOSTS: 'terminal,desktop', HC_SOCKET: core.path, TAB_RECAP_GUI_DIR: join(root, 'g'), TAB_RECAP_HOOKS: 'off', TAB_RECAP_RUN_PACING: 'turn', TAB_RECAP_SESSION_SCOPES: 'on' });
        world.model.answer(1, JSON.stringify(FIRST));
        world.model.answer(2, JSON.stringify(SECOND));
        world.model.answer('default', JSON.stringify({ ops: [] }));
        claudeOwns(world.world.home, 4242);
        core.terminals = [deskAgent('t19', DESK, 4242)];
        world.announce([]);
        world.world.daemon();
        await world.world.awaitLog(/session scopes: on/);
        await world.until(() => (core.subscribed >= 1 ? true : undefined), 'the desktop host watches herdr-core');
        deskTurn();
        await world.until(() => (openScopeFacts(world) === 3 ? true : undefined), 'the first desktop turn wrote the scope');
        deskTurn();
        await world.until(() => (openScopeFacts(world) === 6 ? true : undefined), 'the second desktop turn wrote the scope');
    });

    after(async () => {
        await world.close();
        await core.stop();
        rmSync(root, { recursive: true, force: true });
    });

    test('a new TUI view of a followed session shows its open set at its first frame', { timeout: 30_000 }, async () => {
        const was = world.model.calls().length;
        const agent = { pane_id: MIRROR_PANE, tab_id: MIRROR, workspace_id: 'w1', agent: 'claude', agent_status: 'idle', cwd: '/work', foreground_cwd: '/work', terminal_title_stripped: 'mirror', agent_session: { source: 'claude', agent: 'claude', kind: 'id', value: SESSION } };
        world.world.herdr.reply(Method.SessionSnapshot, { type: 'session_snapshot', snapshot: { agents: [agent], layouts: [], panes: [{ pane_id: MIRROR_PANE, tab_id: MIRROR, workspace_id: 'w1' }], protocol: PROTOCOL, tabs: [{ tab_id: MIRROR, workspace_id: 'w1' }], version: '0', workspaces: [{ workspace_id: 'w1' }] } } as never);
        world.world.herdr.push({ event: 'pane_agent_detected', data: { type: 'pane_agent_detected', pane: { ...agent, focused: false, revision: 1, terminal_id: 'term9' } } });
        const pane = inProcessPane('pane', { ...world.world.env, TERM: 'xterm-256color', TAB_RECAP_TAB: MIRROR, LC_ALL: 'C', LC_MESSAGES: 'C', LANG: 'C' }, world.world.home, { cols: 80, rows: 60 });
        try {
            await pane.painted((screen) => FACTS.filter((text) => text !== 'Store carts in SQLite').every((text) => screen.text.includes(text)), 'the column of the new TUI view lists the scope\'s facts');
            assert.equal(world.model.calls().length, was, 'before any turn end of the new view');
            assert.deepEqual(world.rows(`SELECT pane FROM transcript WHERE tab_id = '${MIRROR}'`), []);
        } finally {
            await pane.close();
        }
    });
});
