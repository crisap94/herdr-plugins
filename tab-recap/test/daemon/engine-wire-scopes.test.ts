import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { instant, type Curating, type Text } from '@stateforge-labs/session-ledger';
import { wireEngine } from '#src/daemon/engine-wire.ts';
import { EventStream } from '#src/recap/application/lane-events.ts';
import { emptyBoard, type Board } from '#src/recap/domain/board.ts';
import type { EventKind } from '#src/recap/domain/event-token.ts';
import type { FollowedSession } from '#src/recap/domain/lane.ts';
import type { ScopeId, SessionKey } from '#src/recap/domain/ids.ts';
import { scratchDir } from '#test/db/support.ts';
import { overlay } from '#test/support/env-overlay.ts';
import { tabId } from '#test/support/ids.ts';
import { NO_REPOS } from '#test/support.ts';
import { DESKTOP_LANE, SCOPE_X, SESSION_X, SESSION_Y, TERMINAL_LANE, askOf, scopeRuns, scopeWorld, type ScopeWorld, type WirePlugs } from '#test/unify/scope-world.ts';

class HeardEvents extends EventStream {
    readonly heard: string[] = [];

    override lane(pane: SessionKey, kind: EventKind): void {
        this.heard.push(`${kind} ${pane}`);
    }
}

const curated: ScopeId[] = [];

const curation: Curating = { request: (scope): Promise<void> => { curated.push(tabId(String(scope))); return Promise.resolve(); }, afterRun: (): Promise<void> => Promise.resolve() };

function eventsOf(): HeardEvents {
    return new HeardEvents({
        tokens: { report: () => Promise.resolve({ kind: 'done' }) },
        workspaces: { reportWorkspace: () => Promise.resolve({ kind: 'done' }), workspaces: () => Promise.resolve({ kind: 'workspaces', ids: [] }) },
        enabled: () => 'present',
        startedAt: instant(1),
        log: (): void => undefined,
    });
}

const wiring = (events: EventStream, board: () => Board) => (plugs: WirePlugs): ReturnType<typeof wireEngine> => wireEngine({
    store: plugs.store, backends: { summarizer: () => plugs.writer, enumerator: () => null }, transcripts: plugs.transcripts, clock: plugs.clock,
    repos: NO_REPOS, curation, events, board, ledger: (): void => undefined, log: (line: Text): void => { plugs.log(line); },
});

async function wired(name: string, run: (world: ScopeWorld, events: HeardEvents, lanes: Map<SessionKey, FollowedSession>, focus: { tab: ScopeId | null }) => Promise<void>): Promise<void> {
    const home = scratchDir(`${name}-home`);
    mkdirSync(join(home, 'config'), { recursive: true });
    const restore = overlay({ HOME: home, HERDR_PLUGIN_CONFIG_DIR: join(home, 'config'), TAB_RECAP_SESSION_SCOPES: 'on' });
    const events = eventsOf();
    const lanes = new Map<SessionKey, FollowedSession>();
    const focus: { tab: ScopeId | null } = { tab: null };
    const world = scopeWorld({ name, wire: wiring(events, () => ({ ...emptyBoard(), lanes, focused: focus.tab })) });
    try {
        assert.ok(world.logs.includes('session scopes: on'), world.logs.join(' | '));
        await run(world, events, lanes, focus);
    } finally {
        world.done();
        restore();
        rmSync(home, { recursive: true, force: true });
    }
}

test('the wired engine reads raw rows: no prompt carries a composed task id or another scope\'s fact, and no task is made twice', async () => {
    await wired('wire-scopes-raw', async (world) => {
        const first = world.lane(TERMINAL_LANE);
        const second = world.lane({ ...TERMINAL_LANE, pane: 'w1:p2' }, SESSION_Y);
        const bare = world.lane({ ...TERMINAL_LANE, pane: 'w1:p3' }, null, 'idle', 'codex');
        for (const n of [1, 2]) {
            world.say(SESSION_X, askOf(`xray ${n}`, 1));
            world.say(SESSION_Y, askOf(`yoke ${n}`, 1));
            world.codexSays(`zulu item 00${n}`);
            await world.turn(TERMINAL_LANE, [first, second, bare]);
        }
        assert.equal(world.calls.length, 6);
        assert.equal(scopeRuns(world, TERMINAL_LANE.tab), 2, 'the view\'s own scope ran for its fallback lane');
        for (const call of world.calls) {
            const own = ['xray', 'yoke', 'zulu'].filter((word) => new RegExp(`[>"]${word} `).test(call.prompt));
            assert.equal(own.length, 1, `one scope's words in a prompt: ${own.join(', ')}`);
            assert.ok(!/id="\d+\./.test(call.prompt), 'no composed id');
            assert.ok(call.request.input.tasks.every((task) => !/^\d+\./.test(task.id)));
        }
        assert.ok(world.calls.filter((call) => call.prompt.includes('<fact ')).length >= 2, 'the second turn shows each scope its own ledger');
        const tasks = world.store.db.prepare('SELECT tab_id, count(*) AS n FROM task GROUP BY tab_id ORDER BY tab_id').all().map((row) => [String(row['tab_id']), Number(row['n'])]);
        assert.deepEqual(tasks, [[SCOPE_X, 1], [`ss:claude:${SESSION_Y}`, 1], [TERMINAL_LANE.tab, 1]], 'each scope keeps its one task: the view\'s second run finds its task by its own id');
    });
});

test('a write in a session scope is announced on the lane of every view that shows it', async () => {
    await wired('wire-scopes-events', async (world, events, lanes) => {
        const terminal = world.lane(TERMINAL_LANE);
        const desktop = world.lane(DESKTOP_LANE);
        const other = world.lane({ ...TERMINAL_LANE, tab: 'w1:t2', pane: 'w1:p9' }, SESSION_Y);
        [terminal, desktop, other].forEach((lane) => { lanes.set(lane.pane, lane); });
        world.recaps.sync(tabId(TERMINAL_LANE.tab), [terminal]);
        world.recaps.sync(tabId(DESKTOP_LANE.tab), [desktop]);
        world.say(SESSION_X, askOf('announce', 1));
        await world.turn(DESKTOP_LANE, [desktop]);
        assert.equal(scopeRuns(world, SCOPE_X), 1);
        assert.deepEqual(events.heard.filter((line) => line.startsWith('recap-written')).toSorted(), [`recap-written ${DESKTOP_LANE.pane}`, `recap-written ${TERMINAL_LANE.pane}`].toSorted());
    });
});

test('the wired engine paces a session scope by its views: shown in a focused terminal view, its run is not deferred though the desktop view that ended the turn is hidden', async () => {
    await wired('wire-scopes-visible', async (world, _events, lanes, focus) => {
        const terminal = world.lane(TERMINAL_LANE);
        const desktop = world.lane(DESKTOP_LANE);
        [terminal, desktop].forEach((lane) => { lanes.set(lane.pane, lane); });
        focus.tab = tabId(TERMINAL_LANE.tab);
        world.recaps.sync(tabId(TERMINAL_LANE.tab), [terminal]);
        world.recaps.sync(tabId(DESKTOP_LANE.tab), [desktop]);
        world.say(SESSION_X, askOf('paced', 1));
        world.recaps.turnEnded(tabId(DESKTOP_LANE.tab), [desktop], 'turn-ended');
        assert.deepEqual(world.logs.filter((line) => line.includes('deferred (not visible)')), [], 'the run is not deferred');
        focus.tab = null;
        world.say(SESSION_X, askOf('hidden', 1));
        await world.engine.flushAll();
        world.recaps.turnEnded(tabId(DESKTOP_LANE.tab), [desktop], 'turn-ended');
        assert.equal(world.logs.filter((line) => line.includes('deferred (not visible)')).length, 1, 'with no view shown the run waits');
    });
});

test('a curate asked for a session scope whose run is deferred as hidden starts at once and runs the deferred recap first', async () => {
    await wired('wire-scopes-curate-deferred', async (world, _events, lanes) => {
        const desktop = world.lane(DESKTOP_LANE);
        lanes.set(desktop.pane, desktop);
        world.recaps.sync(tabId(DESKTOP_LANE.tab), [desktop]);
        world.say(SESSION_X, askOf('first', 1));
        await world.turn(DESKTOP_LANE, [desktop]);
        const runs = scopeRuns(world, SCOPE_X);
        const deferred = (): number => world.logs.filter((line) => line.includes(`recap ${SCOPE_X}: deferred (not visible)`)).length;
        const before = deferred();
        world.say(SESSION_X, askOf('hidden', 1));
        world.recaps.turnEnded(tabId(DESKTOP_LANE.tab), [desktop], 'turn-ended');
        assert.equal(deferred(), before + 1, 'the run waits for a view');
        curated.length = 0;
        const asked = world.engine.curate(tabId(SCOPE_X));
        const settled = await Promise.race([asked.then(() => 'curated'), new Promise<string>((resolve) => { setTimeout(() => { resolve('still waiting'); }, 2000); })]);
        assert.equal(settled, 'curated', 'the curate does not wait out the deferral');
        assert.deepEqual(curated, [tabId(SCOPE_X)]);
        assert.equal(scopeRuns(world, SCOPE_X), runs + 1, 'the deferred recap ran before the curate, so the story reads the new facts');
    });
});
