import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cursorOf, instant, sourcePathOf, type Instant } from '@stateforge-labs/session-ledger';
import type { Store } from '#src/adapters/db/database.ts';
import { FLOOR_LEASE_MS } from '#src/adapters/transcripts/floored.ts';
import { createReceiver } from '#src/adapters/hooks/receiver.ts';
import { createPreCompacts } from '#src/adapters/hooks/pre-compacts.ts';
import { createTurnEnds } from '#src/adapters/hooks/turn-ends.ts';
import { laneFrom } from '#src/recap/domain/lane.ts';
import { agentKind, paneId, tabId } from '#test/support/ids.ts';
import { seenLane } from '#test/support/seen.ts';
import { add, sourceOf, step } from '#test/unify/shared-world.ts';
import { DESKTOP_LANE, SESSION, TERMINAL_LANE, cursorOfTab, floorWorld, runReads, turnsOf, type FloorWorld, type Lane } from '#test/unify/floor-world.ts';

const callsFor = (world: FloorWorld, lane: Lane): number => world.calls.filter((call) => call.tab === lane.tab).length;

async function bothFollow(world: FloorWorld): Promise<void> {
    world.append(turnsOf('before', 2));
    await world.request(TERMINAL_LANE);
    await world.request(DESKTOP_LANE);
    world.calls.length = 0;
}

async function within(probe: () => boolean, ms: number): Promise<boolean> {
    const until = Date.now() + ms;
    while (!probe() && Date.now() < until) {
        await new Promise<void>((resolve) => { setTimeout(resolve, 2); });
    }
    return probe();
}

test('one session in a TUI tab and a herdr-app tab: each turn\'s bytes are extracted once', async () => {
    const world = floorWorld({ name: 'e2e102-once' });
    try {
        await bothFollow(world);
        const runsBefore = runReads(world.store, DESKTOP_LANE.tab).length;
        world.append(turnsOf('one', 1));
        await world.turn(TERMINAL_LANE);
        await world.turn(DESKTOP_LANE);
        assert.equal(world.calls.length, 1, 'the writer is asked once for the turn');
        assert.equal(callsFor(world, TERMINAL_LANE), 1, 'the tab that ended first extracted it');
        assert.ok(world.calls[0]?.prompt.includes('one ask 001'));
        assert.equal(runReads(world.store, DESKTOP_LANE.tab).length, runsBefore, 'the herdr-app tab ran the no-entries path: no new run');
        assert.equal(cursorOfTab(world.store, DESKTOP_LANE.tab, world.source), cursorOfTab(world.store, TERMINAL_LANE.tab, world.source), 'the herdr-app tab\'s cursor now equals the TUI tab\'s');
        assert.equal(cursorOfTab(world.store, TERMINAL_LANE.tab, world.source), world.size());
    } finally {
        world.done();
    }
});

test('the tab that ends first extracts', async () => {
    const world = floorWorld({ name: 'e2e102-first' });
    try {
        await bothFollow(world);
        world.append(turnsOf('one', 1));
        await world.turn(TERMINAL_LANE);
        await world.turn(DESKTOP_LANE);
        world.calls.length = 0;
        world.append(turnsOf('two', 1));
        await world.turn(DESKTOP_LANE);
        await world.turn(TERMINAL_LANE);
        assert.equal(world.calls.length, 1);
        assert.equal(callsFor(world, DESKTOP_LANE), 1, 'the herdr-app tab ended first and extracted the turn');
        assert.ok(world.calls[0]?.prompt.includes('two ask 001'));
        assert.ok(!(world.calls[0]?.prompt.includes('one ask 001') ?? true), 'the earlier turn is not extracted again');
        assert.equal(callsFor(world, TERMINAL_LANE), 0);
    } finally {
        world.done();
    }
});

test('both views end a turn at the same instant', async () => {
    const world = floorWorld({ name: 'e2e102-instant' });
    try {
        await bothFollow(world);
        world.append(turnsOf('same', 1));
        const innerBefore = world.reads.length;
        const reads = world.gateReads();
        const first = world.turn(TERMINAL_LANE);
        const second = world.turn(DESKTOP_LANE);
        let secondDone = false;
        void second.then((): boolean => { secondDone = true; return secondDone; });
        assert.ok(await within(() => secondDone || reads.arrived() > 1, 2_000), 'the second tab finished or reached the reader');
        assert.equal(reads.arrived(), 1, 'the second tab never reached the inner reader: the pending reservation answered it');
        assert.equal(world.reads.length - innerBefore, 1);
        assert.ok(secondDone, 'the second tab returned the no-growth chunk and finished');
        const writer = world.gateWriter();
        reads.open();
        assert.ok(await within(() => writer.arrived() === 1, 2_000), 'the first tab reached the writer');
        await world.turn(DESKTOP_LANE);
        assert.equal(world.reads.length - innerBefore, 1, 'while the first run is not stored, the settled reservation still holds the bytes');
        writer.open();
        await first;
        assert.equal(world.calls.length, 1, 'one call for the turn');
        assert.equal(callsFor(world, TERMINAL_LANE), 1);
        const end = world.size();
        assert.equal(world.store.floors.reservations.blockerOf(agentKind('claude'), sourcePathOf(world.source), tabId('w7:t1'), { cursor: cursorOf(0), tail: null }, instant(world.clock.at)), null, 'after the first run stored its cursor, the reservation is gone');
        await world.turn(DESKTOP_LANE);
        assert.equal(cursorOfTab(world.store, DESKTOP_LANE.tab, world.source), end, 'the second tab is lifted to the stored cursor');
        assert.equal(world.calls.length, 1);
    } finally {
        world.done();
    }
});

test('a tab whose read starts after another tab located the session still reads as itself', async () => {
    const world = floorWorld({ name: 'e2e102-scope' });
    try {
        await bothFollow(world);
        world.append(turnsOf('late', 1));
        const located = world.gateNextLocate();
        const first = world.turn(DESKTOP_LANE);
        assert.ok(await within(() => located.arrived() === 1, 2_000), 'the herdr-app tab is held after it located the session');
        await world.turn(TERMINAL_LANE);
        assert.equal(callsFor(world, TERMINAL_LANE), 1, 'the TUI tab located the session last and extracted the turn');
        located.open();
        await first;
        assert.equal(world.calls.length, 1, 'the held tab read as itself, found the floor at the TUI tab\'s cursor and made no call');
        assert.equal(callsFor(world, DESKTOP_LANE), 0);
        assert.equal(cursorOfTab(world.store, DESKTOP_LANE.tab, world.source), world.size());
    } finally {
        world.done();
    }
});

test('a failed run does not lose the bytes', async () => {
    const world = floorWorld({ name: 'e2e102-failed' });
    try {
        await bothFollow(world);
        const floor = cursorOfTab(world.store, TERMINAL_LANE.tab, world.source);
        world.append(turnsOf('lost', 1));
        world.failNext();
        await world.turn(TERMINAL_LANE);
        assert.equal(world.calls.length, 1, 'the first tab asked and failed');
        await world.turn(DESKTOP_LANE);
        assert.equal(world.calls.length, 1, 'within the lease the other tab waits');
        world.clock.at += FLOOR_LEASE_MS;
        await world.turn(DESKTOP_LANE);
        assert.equal(world.calls.length, 2, 'after the lease the other tab makes one call');
        const late = world.calls[1];
        assert.equal(late?.tab, DESKTOP_LANE.tab);
        assert.ok(late.prompt.includes('lost ask 001'), 'with the turn\'s entries');
        assert.equal(world.reads.at(-1)?.cursor, floor, 'read from the old floor');
    } finally {
        world.done();
    }
});

test('a tab with other lanes still runs for them', async () => {
    const world = floorWorld({ name: 'e2e102-codex' });
    try {
        world.append(turnsOf('before', 2));
        await world.request(TERMINAL_LANE);
        const codexPane: Lane = { tab: DESKTOP_LANE.tab, pane: 't20', workspace: DESKTOP_LANE.workspace };
        await world.turn(DESKTOP_LANE, [codexPane]);
        world.calls.length = 0;
        world.append(turnsOf('shared', 1));
        world.codexTurn('codex only work');
        await world.turn(TERMINAL_LANE);
        await world.turn(DESKTOP_LANE, [codexPane]);
        assert.equal(world.calls.length, 2, 'one call for the claude bytes, one for the codex lane');
        assert.equal(world.calls[0]?.tab, TERMINAL_LANE.tab);
        const desk = world.calls[1];
        assert.equal(desk?.tab, DESKTOP_LANE.tab);
        assert.ok(desk.prompt.includes('codex only work'));
        assert.ok(!desk.prompt.includes('shared ask 001'), 'no claude entry the TUI tab already extracted');
    } finally {
        world.done();
    }
});

test('the hook Stop runs one tab and the other makes no call', async () => {
    const world = floorWorld({ name: 'e2e102-hook' });
    try {
        await bothFollow(world);
        world.append(turnsOf('hook', 1));
        const clock = { now: (): Instant => instant(world.clock.at) };
        const lane = laneFrom(seenLane({ paneId: TERMINAL_LANE.pane, tabId: TERMINAL_LANE.tab, workspaceId: TERMINAL_LANE.workspace, agent: 'claude', session: SESSION }));
        const ran: Promise<void>[] = [];
        const receiver = createReceiver({
            followed: () => ({ tab: tabId(TERMINAL_LANE.tab), pane: paneId(TERMINAL_LANE.pane), lane }),
            lanesOf: () => [lane],
            observe: (): void => undefined,
            recaps: { turnEnded: (): void => { ran.push(world.turn(TERMINAL_LANE)); } },
            engine: { sessionStarted: (): void => undefined, compacted: () => { throw new Error('no compaction in this row'); } },
            turnEnds: createTurnEnds(clock),
            preCompacts: createPreCompacts(),
            claimIdle: () => 'declined',
            restoreMode: () => 'off',
            rebindMode: () => 'off',
            rebind: { rebind: async () => {} },
            clock,
            log: (): void => undefined,
        });
        receiver.handle({ harness: 'claude', kind: 'stop', native: 'Stop', session: SESSION, source: null, cwd: '/work/repo' });
        assert.equal(ran.length, 1, 'the Stop hook ran the tab it follows');
        await Promise.all(ran);
        await world.turn(DESKTOP_LANE);
        assert.equal(world.calls.length, 1, 'one call in total');
        assert.equal(callsFor(world, TERMINAL_LANE), 1);
    } finally {
        world.done();
    }
});

const OTHER_TAB = 'w5:t1';
const OTHER_SESSION = '0ddba11c-2222-3333-4444-555566667777';

function rowsOfTab(store: Store, tab: string): Readonly<Record<string, readonly string[]>> {
    const all = (sql: string): readonly string[] => store.db.prepare(sql).all(tab).map((row) => JSON.stringify(row, (_key, value: unknown) => (value instanceof Uint8Array ? Buffer.from(value).toString('hex') : value)));
    return {
        fact: all('SELECT * FROM fact WHERE tab_id = ? ORDER BY id'),
        task: all('SELECT * FROM task WHERE tab_id = ? ORDER BY id'),
        chapter: all('SELECT * FROM chapter WHERE tab_id = ? ORDER BY id'),
        run_task: all('SELECT run_task.* FROM run_task JOIN run ON run.id = run_task.run_id JOIN chapter ON chapter.id = run.chapter_id WHERE chapter.tab_id = ? ORDER BY run_task.run_id, run_task.task_id'),
    };
}

test('other tabs\' rows are untouched', async () => {
    const world = floorWorld({ name: 'e2e102-others' });
    try {
        step(world.store, { tab: OTHER_TAB, at: world.clock.at - 600_000, lanes: [{ pane: 'w5:p1', source: sourceOf('-other'), cursor: 4_000 }], tasks: [{ key: 'other', name: 'Other work', ops: [add('goal', 'other goal'), add('now', 'other now'), add('decisions', 'other choice')] }] });
        const before = rowsOfTab(world.store, OTHER_TAB);
        assert.ok((before['fact'] ?? []).length > 0 && (before['task'] ?? []).length > 0 && (before['run_task'] ?? []).length > 0, 'the third tab has rows to keep');
        await bothFollow(world);
        world.append(turnsOf('one', 1));
        await world.turn(TERMINAL_LANE);
        await world.turn(DESKTOP_LANE);
        world.append(turnsOf('two', 1));
        await world.turn(DESKTOP_LANE);
        await world.turn(TERMINAL_LANE);
        const after = rowsOfTab(world.store, OTHER_TAB);
        assert.deepEqual(['fact', 'task', 'chapter', 'run_task'].filter((table) => JSON.stringify(before[table]) !== JSON.stringify(after[table])), []);
    } finally {
        world.done();
    }
});

interface Kept {
    readonly transcript: readonly string[];
    readonly runRead: readonly string[];
}

const keptOf = (store: Store): Kept => ({
    transcript: store.db.prepare('SELECT tab_id, pane, agent, source, attached, position, cursor, tail, title, last_prompt, claude_note, first_seen FROM transcript ORDER BY tab_id, pane, source').all().map((row) => JSON.stringify(row)),
    runRead: store.db.prepare('SELECT t.tab_id, t.pane, t.source, run.at, r.from_cursor, r.to_cursor FROM run_read r JOIN transcript t ON t.id = r.transcript_id JOIN run ON run.id = r.run_id ORDER BY run.at, t.tab_id, t.pane').all().map((row) => JSON.stringify(row)),
});

async function unsharedRun(seam: boolean): Promise<Kept> {
    const world = floorWorld({ name: `e2e102-unshared-${String(seam)}`, seam });
    const second: Lane = { tab: 'w2:t1', pane: 'w2:p1', workspace: 'w2' };
    try {
        world.append(turnsOf('alone', 2));
        await world.turn(TERMINAL_LANE);
        world.clock.at += 60_000;
        world.append(turnsOf('alone-more', 1));
        await world.turn(TERMINAL_LANE);
        world.appendTo(OTHER_SESSION, turnsOf('second', 2));
        await world.turn(second, [], OTHER_SESSION);
        world.clock.at += 60_000;
        world.appendTo(OTHER_SESSION, turnsOf('second-more', 1));
        await world.turn(second, [], OTHER_SESSION);
        return keptOf(world.store);
    } finally {
        world.done();
    }
}

test('a store with no shared source keeps its rows', async () => {
    const on = await unsharedRun(true);
    const off = await unsharedRun(false);
    assert.ok(on.runRead.length >= 2, 'the runs read');
    assert.deepEqual(on.transcript.map((row) => row.replace(/e2e102-unshared-true[^/]*/g, 'DIR')), off.transcript.map((row) => row.replace(/e2e102-unshared-false[^/]*/g, 'DIR')));
    assert.deepEqual(on.runRead.map((row) => row.replace(/e2e102-unshared-true[^/]*/g, 'DIR')), off.runRead.map((row) => row.replace(/e2e102-unshared-false[^/]*/g, 'DIR')));
});
