import { test } from 'node:test';
import assert from 'node:assert/strict';
import { duration, instant, must, parseHarnessKind, parseSessionId, type Instant, type Pacing, type Shown } from '@stateforge-labs/session-ledger';
import { createReceiver } from '#src/adapters/hooks/receiver.ts';
import { createPreCompacts } from '#src/adapters/hooks/pre-compacts.ts';
import { createTurnEnds } from '#src/adapters/hooks/turn-ends.ts';
import { scopedStore } from '#src/adapters/db/scoped-reads.ts';
import { knownOr } from '#src/ports/guarded-reads.ts';
import { scopedVisible } from '#src/engine/scoped-recaps.ts';
import type { ScopeId } from '#src/recap/domain/ids.ts';
import { paneId, tabId } from '#test/support/ids.ts';
import { DESKTOP_LANE, SCOPE_X, SCOPE_Y, SESSION_X, SESSION_Y, TERMINAL_LANE, askOf, scopeRuns, scopeWorld, scopesOn, turnScript, type ScopeWorld } from '#test/unify/scope-world.ts';

const followedBy = (world: ScopeWorld, session: string): string | null => world.engine.followedBy(must(parseHarnessKind('claude')), must(parseSessionId(session)))?.scope ?? null;

interface Listed { readonly ids: readonly string[]; readonly facts: readonly string[] }

function shownIn(world: ScopeWorld, view: string): Listed {
    const store = scopedStore(world.store);
    const recap = knownOr(store.records.readRecap(tabId(view)), null);
    const tasks = recap?.tasks ?? [];
    return { ids: tasks.map((task) => task.id), facts: tasks.flatMap((task) => knownOr(store.ledger.openOf({ scope: tabId(view), key: task.id }), []).map((fact) => fact.text)).toSorted() };
}

const tabRows = (world: ScopeWorld): readonly string[] => world.store.db.prepare('SELECT id FROM tab ORDER BY id').all().map((row) => String(row['id']));

test('one session in a TUI tab and a herdr-app tab: one writer call per turn, both views show the same tasks', async () => {
    const world = scopeWorld(scopesOn({ name: 'e2e108-one' }));
    try {
        await turnScript(world);
        assert.equal(world.calls.length, 3);
        assert.deepEqual(world.asked, [SCOPE_X, SCOPE_X, SCOPE_X]);
        const terminal = shownIn(world, TERMINAL_LANE.tab);
        assert.ok(terminal.facts.length >= 4, terminal.facts.join(', '));
        assert.deepEqual(shownIn(world, DESKTOP_LANE.tab), terminal);
        assert.equal(scopeRuns(world, TERMINAL_LANE.tab), 0);
        assert.equal(scopeRuns(world, DESKTOP_LANE.tab), 0);
        assert.deepEqual(tabRows(world), [SCOPE_X], 'no row of another tab is written');
    } finally {
        world.done();
    }
});

test('a view\'s lane closes and the other view keeps the follow', async () => {
    const world = scopeWorld(scopesOn({ name: 'e2e108-k2' }));
    try {
        const terminal = world.lane(TERMINAL_LANE);
        const desktop = world.lane(DESKTOP_LANE);
        world.recaps.sync(tabId(TERMINAL_LANE.tab), [terminal]);
        world.recaps.sync(tabId(DESKTOP_LANE.tab), [desktop]);
        world.say(SESSION_X, askOf('one', 1));
        await world.turn(TERMINAL_LANE, [terminal]);
        assert.equal(followedBy(world, SESSION_X), SCOPE_X);
        world.recaps.sync(tabId(TERMINAL_LANE.tab), []);
        assert.equal(followedBy(world, SESSION_X), SCOPE_X);
        world.say(SESSION_X, askOf('two', 1));
        await world.turn(DESKTOP_LANE, [desktop]);
        assert.equal(followedBy(world, SESSION_X), SCOPE_X);
        assert.equal(world.calls.length, 2, 'exactly one run for turn 2');
        assert.equal(scopeRuns(world, SCOPE_X), 2);
    } finally {
        world.done();
    }
});

test('a hook Stop for the session runs the scope once', async () => {
    const world = scopeWorld(scopesOn({ name: 'e2e108-hook' }));
    try {
        const terminal = world.lane(TERMINAL_LANE);
        const desktop = world.lane(DESKTOP_LANE);
        world.recaps.sync(tabId(TERMINAL_LANE.tab), [terminal]);
        world.recaps.sync(tabId(DESKTOP_LANE.tab), [desktop]);
        world.say(SESSION_X, askOf('hook', 1));
        const clock = { now: (): Instant => instant(world.clock.at) };
        const receiver = createReceiver({
            followed: () => ({ tab: tabId(DESKTOP_LANE.tab), pane: paneId(DESKTOP_LANE.pane), lane: desktop }),
            lanesOf: () => [desktop], observe: (): void => undefined, recaps: world.recaps, engine: world.engine, targets: world.store.scopes,
            turnEnds: createTurnEnds(clock), preCompacts: createPreCompacts(), claimIdle: () => 'declined', restoreMode: () => 'off', rebindMode: () => 'off',
            rebind: { rebind: async () => {} }, clock, log: (): void => undefined,
        });
        receiver.handle({ harness: 'claude', kind: 'stop', native: 'Stop', session: SESSION_X, source: null, cwd: '/work/repo' });
        await world.engine.flushAll();
        assert.deepEqual(world.asked, [SCOPE_X]);
    } finally {
        world.done();
    }
});

test('a fallback lane moves to its scope when the id arrives', async () => {
    const world = scopeWorld(scopesOn({ name: 'e2e108-fallback' }));
    try {
        const bare = world.lane(TERMINAL_LANE, null, 'idle', 'codex');
        world.codexSays('fallback item 001');
        await world.turn(TERMINAL_LANE, [bare]);
        assert.deepEqual(world.asked, [TERMINAL_LANE.tab]);
        const known = world.lane(TERMINAL_LANE, SESSION_Y, 'idle', 'codex');
        world.codexSays('scoped item 001');
        await world.turn(TERMINAL_LANE, [known]);
        const scope = `ss:codex:${SESSION_Y}`;
        assert.deepEqual(world.asked, [TERMINAL_LANE.tab, scope]);
        const recap = knownOr(scopedStore(world.store).records.readRecap(tabId(TERMINAL_LANE.tab)), null);
        assert.deepEqual(recap?.tasks.map((task) => task.id), ['t1'], 'the scope carries the view\'s fallback task, whose own rows are hidden');
        const shown = shownIn(world, TERMINAL_LANE.tab).facts;
        assert.equal(shown.length, 2, shown.join(', '));
        assert.deepEqual(tabRows(world), [scope, TERMINAL_LANE.tab].toSorted(), 'the fallback rows stay in the view');
    } finally {
        world.done();
    }
});

test('a session switch makes a new scope; the old one is unfollowed when no view shows it', async () => {
    const world = scopeWorld(scopesOn({ name: 'e2e108-switch' }));
    try {
        const first = world.lane(TERMINAL_LANE);
        world.say(SESSION_X, askOf('first', 1));
        await world.turn(TERMINAL_LANE, [first]);
        assert.equal(followedBy(world, SESSION_X), SCOPE_X);
        const second = world.lane(TERMINAL_LANE, SESSION_Y);
        world.say(SESSION_Y, askOf('switch', 1));
        await world.turn(TERMINAL_LANE, [second]);
        assert.equal(followedBy(world, SESSION_Y), SCOPE_Y);
        assert.equal(followedBy(world, SESSION_X), null);
        assert.deepEqual(world.asked, [SCOPE_X, SCOPE_Y]);
    } finally {
        world.done();
    }
});

const watching = (scope: ScopeId): Shown => (scope === TERMINAL_LANE.tab ? 'shown' : 'hidden');

test('a scope shown in a visible terminal view is not deferred', async () => {
    const smart: Pacing = { kind: 'smart', quiet: duration(600_000), maxWait: duration(3_600_000) };
    const world = scopeWorld(scopesOn({ name: 'e2e108-paced', pacing: smart, visible: (store) => scopedVisible(watching, store.scopes) }));
    try {
        const terminal = world.lane(TERMINAL_LANE);
        const desktop = world.lane(DESKTOP_LANE);
        world.recaps.sync(tabId(DESKTOP_LANE.tab), [desktop]);
        world.recaps.sync(tabId(TERMINAL_LANE.tab), [terminal]);
        world.say(SESSION_X, askOf('paced', 1));
        world.recaps.turnEnded(tabId(DESKTOP_LANE.tab), [desktop], 'turn-ended');
        assert.deepEqual(world.logs.filter((line) => line.includes('deferred (not visible)')), [], 'the run is not deferred');
        await world.engine.flushAll();
        assert.deepEqual(world.asked, [SCOPE_X]);
    } finally {
        world.done();
    }
});
