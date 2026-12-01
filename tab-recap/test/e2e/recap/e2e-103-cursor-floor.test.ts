import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countOf, cursorOf, grewOf, instant, sourcePathOf, textOf } from '@stateforge-labs/session-ledger';
import type { ChunkResult, LegacySessionReader as SessionReader, Located, PromptResult } from '@stateforge-labs/session-ledger';
import { FlooredRegistry } from '#src/adapters/transcripts/floored.ts';
import { registryWith } from '#test/fakes/transcript-registry.ts';
import { agentKind } from '#test/support/ids.ts';
import { memoryStore } from '#test/db/support.ts';
import { step } from '#test/unify/shared-world.ts';
import { DESKTOP_LANE, TERMINAL_LANE, floorWorld, runReads, turnsOf, type FloorWorld, type Lane } from '#test/unify/floor-world.ts';

interface Marks {
    readonly a: number;
    readonly c: number;
    readonly d: number;
}

function filled(world: FloorWorld): Marks {
    world.append(turnsOf('early', 3));
    const a = world.size();
    world.append(turnsOf('gap', 3));
    const c = world.size();
    world.append(turnsOf('late', 3));
    const d = world.size();
    world.append(turnsOf('fresh', 2));
    return { a, c, d };
}

const rowAt = (world: FloorWorld, lane: Lane, cursor: number, at: number): void => {
    step(world.store, { tab: lane.tab, at, lanes: [{ pane: lane.pane, source: world.source, cursor }] });
};

const promptOf = (world: FloorWorld): string => world.calls.at(-1)?.prompt ?? '';

test('a view that starts following a session read elsewhere starts at the floor', async () => {
    const world = floorWorld({ name: 'e2e103-start' });
    try {
        const { c } = filled(world);
        rowAt(world, DESKTOP_LANE, c, world.clock.at - 3_600_000);
        await world.turn(TERMINAL_LANE);
        assert.deepEqual(world.reads[0], { source: world.source, cursor: c, tail: `tail-${String(c)}` }, 'the read starts at the floor, with the other tab\'s tail');
        assert.deepEqual(runReads(world.store, TERMINAL_LANE.tab).map((read) => read.from), [c]);
        const prompt = promptOf(world);
        assert.ok(prompt.includes('late ask 001') && prompt.includes('fresh ask 002'), 'the entries after the floor are summarised');
        assert.ok(!prompt.includes('gap ask') && !prompt.includes('early ask'), 'nothing before the floor reaches the prompt');
    } finally {
        world.done();
    }
});

test('a tab behind the floor is lifted, the gap is not read', async () => {
    const world = floorWorld({ name: 'e2e103-lift' });
    try {
        const { a, c } = filled(world);
        rowAt(world, TERMINAL_LANE, a, world.clock.at - 7_200_000);
        rowAt(world, DESKTOP_LANE, c, world.clock.at - 3_600_000);
        await world.turn(TERMINAL_LANE);
        assert.equal(world.reads[0]?.cursor, c, 'the first read is from the floor');
        assert.ok(!promptOf(world).includes('gap ask'), 'no entry between the tab\'s cursor and the floor reaches the prompt');
        assert.ok(promptOf(world).includes('late ask 001'));
        assert.deepEqual(runReads(world.store, TERMINAL_LANE.tab).map((read) => read.from).at(-1), c);
    } finally {
        world.done();
    }
});

test('the floor is never lower than the tab\'s own cursor', async () => {
    const world = floorWorld({ name: 'e2e103-never-lower' });
    try {
        const { c, d } = filled(world);
        rowAt(world, TERMINAL_LANE, d, world.clock.at - 7_200_000);
        rowAt(world, DESKTOP_LANE, c, world.clock.at - 3_600_000);
        await world.turn(TERMINAL_LANE);
        assert.equal(world.reads[0]?.cursor, d);
        assert.ok(!promptOf(world).includes('late ask'));
        assert.equal(runReads(world.store, TERMINAL_LANE.tab).map((read) => read.from).at(-1), d);
    } finally {
        world.done();
    }
});

test('the screen fallback is not floored', async () => {
    const seen: number[] = [];
    const fallback: SessionReader = {
        agent: agentKind('screen'),
        inFlight: { kind: 'unsupported', why: 'unregistered-reader' },
        locate: (): Promise<Located> => Promise.resolve({ kind: 'located', source: sourcePathOf('screen:w1:p1') }),
        latestPrompt: (): Promise<PromptResult> => Promise.resolve({ kind: 'prompt', text: null }),
        read: (_source, was): Promise<ChunkResult> => {
            seen.push(was.cursor);
            return Promise.resolve({ kind: 'chunk', entries: [{ role: 'user', text: textOf('on screen') }], title: null, lastPrompt: null, harnessRecap: null, notes: [], position: { cursor: cursorOf(was.cursor + 1), tail: null }, grew: grewOf(true) });
        },
    };
    const store = memoryStore();
    try {
        step(store, { tab: DESKTOP_LANE.tab, at: 1, lanes: [{ pane: DESKTOP_LANE.pane, source: 'screen:w1:p1', cursor: 50 }] });
        const registry = new FlooredRegistry(registryWith({}, fallback), store.floors, () => ({ sessionShare: 'on' }), { now: (): ReturnType<typeof instant> => instant(1) });
        const reader = registry.readerFor(agentKind('aider'));
        assert.equal(reader, fallback, 'the inner registry\'s fallback object itself');
        assert.equal(registry.exact(agentKind('aider')), undefined);
        await reader.read(sourcePathOf('screen:w1:p1'), { cursor: cursorOf(3), tail: null }, countOf(100));
        assert.deepEqual(seen, [3], 'the fallback saw its own position');
    } finally {
        store.close();
    }
});

test('off restores two extractions', async () => {
    const world = floorWorld({ name: 'e2e103-off', share: 'off' });
    try {
        world.append(turnsOf('before', 2));
        await world.request(TERMINAL_LANE);
        await world.request(DESKTOP_LANE);
        const stored = world.size();
        world.calls.length = 0;
        world.append(turnsOf('both', 1));
        await world.turn(TERMINAL_LANE);
        await world.turn(DESKTOP_LANE);
        assert.equal(world.calls.length, 2, 'one call per tab');
        assert.deepEqual(world.calls.map((call) => call.tab), [TERMINAL_LANE.tab, DESKTOP_LANE.tab]);
        assert.ok(world.calls.every((call) => call.prompt.includes('both ask 001')));
        assert.equal(runReads(world.store, DESKTOP_LANE.tab).at(-1)?.from, stored, 'run_read.from is the tab\'s stored cursor');
        world.calls.length = 0;
        const before = world.size();
        world.append(turnsOf('again', 1));
        await world.turn(DESKTOP_LANE);
        await world.turn(TERMINAL_LANE);
        assert.equal(world.calls.length, 2);
        assert.equal(runReads(world.store, TERMINAL_LANE.tab).at(-1)?.from, before);
    } finally {
        world.done();
    }
});
