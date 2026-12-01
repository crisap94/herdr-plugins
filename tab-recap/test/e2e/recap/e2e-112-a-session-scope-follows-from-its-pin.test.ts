import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Engine } from '@stateforge-labs/session-ledger';
import { DisplayedWriter } from '#src/adapters/job/scope-display.ts';
import { scopedRecaps } from '#src/engine/scoped-recaps.ts';
import { laneFrom, type FollowedSession } from '#src/recap/domain/lane.ts';
import { tabId } from '#test/support/ids.ts';
import { seenLane } from '#test/support/seen.ts';
import { DESKTOP_LANE, SCOPE_X, SESSION_X, TERMINAL_LANE, askOf, scopeRuns, scopeWorld, type Lane, type ScopeParts, type ScopeWorld } from '#test/unify/scope-world.ts';

interface Followed { readonly scope: string; readonly key: string; readonly cwd: string | null }

function spied(engine: Engine, follows: Followed[]): Engine {
    return {
        follow: (scope, session): void => { follows.push({ scope, key: session.key, cwd: session.cwd }); engine.follow(scope, session); },
        unfollow: (scope, key): void => { engine.unfollow(scope, key); },
        followedBy: (harness, session) => engine.followedBy(harness, session),
        turnEnded: (scope, key, cause, attention): void => { engine.turnEnded(scope, key, cause, attention); },
        sessionStarted: (scope, key, now): void => { engine.sessionStarted(scope, key, now); },
        refresh: (scope) => engine.refresh(scope),
        flush: (scope, why) => engine.flush(scope, why),
        flushAll: () => engine.flushAll(),
        compacted: (scope, key) => engine.compacted(scope, key),
        history: (scope, key) => engine.history(scope, key),
        curate: (scope) => engine.curate(scope),
    };
}

const watched = (name: string, follows: Followed[]): ScopeParts => ({
    name,
    recaps: (engine, store) => { store.scopes.enable(); return scopedRecaps(spied(engine, follows), store.scopes); },
    writer: (inner, store) => new DisplayedWriter(inner, store.scopes),
});

const laneAt = (world: ScopeWorld, view: Lane, cwd: string): FollowedSession => {
    world.lane(view);
    return laneFrom(seenLane({ paneId: view.pane, tabId: view.tab, workspaceId: view.workspace, agent: 'claude', session: SESSION_X, status: 'idle', cwd }));
};

const scopeFollows = (follows: Followed[]): readonly Followed[] => follows.filter((one) => one.scope === SCOPE_X);

test('only the pin view\'s lane follows a session scope two views hold', () => {
    const follows: Followed[] = [];
    const world = scopeWorld(watched('e2e112-one', follows));
    try {
        const terminal = laneAt(world, TERMINAL_LANE, '/work/terminal');
        const desktop = laneAt(world, DESKTOP_LANE, '/work/desktop');
        world.recaps.sync(tabId(TERMINAL_LANE.tab), [terminal]);
        world.recaps.sync(tabId(DESKTOP_LANE.tab), [desktop]);
        world.recaps.sync(tabId(DESKTOP_LANE.tab), [desktop]);
        assert.deepEqual(scopeFollows(follows), [{ scope: SCOPE_X, key: SESSION_X, cwd: '/work/terminal' }], 'one follow, from the pin view\'s lane');
    } finally {
        world.done();
    }
});

test('the pin view takes the follow back when it shows the session again', () => {
    const follows: Followed[] = [];
    const world = scopeWorld(watched('e2e112-back', follows));
    try {
        const terminal = laneAt(world, TERMINAL_LANE, '/work/terminal');
        const desktop = laneAt(world, DESKTOP_LANE, '/work/desktop');
        world.recaps.sync(tabId(TERMINAL_LANE.tab), [terminal]);
        world.recaps.sync(tabId(DESKTOP_LANE.tab), [desktop]);
        world.recaps.sync(tabId(TERMINAL_LANE.tab), []);
        world.recaps.sync(tabId(DESKTOP_LANE.tab), [desktop]);
        assert.deepEqual(scopeFollows(follows).map((one) => one.cwd), ['/work/terminal', '/work/desktop'], 'the desktop view follows while the pin view is gone');
        world.recaps.sync(tabId(TERMINAL_LANE.tab), [terminal]);
        world.recaps.sync(tabId(DESKTOP_LANE.tab), [desktop]);
        assert.deepEqual(scopeFollows(follows).map((one) => one.cwd), ['/work/terminal', '/work/desktop', '/work/terminal']);
    } finally {
        world.done();
    }
});

test('a refresh of a view that shows only a session scope runs the scope', async () => {
    const world = scopeWorld(watched('e2e112-refresh', []));
    try {
        const terminal = world.lane(TERMINAL_LANE);
        world.say(SESSION_X, askOf('refresh', 1));
        await world.recaps.refresh(tabId(TERMINAL_LANE.tab), [terminal]);
        await world.engine.flushAll();
        assert.deepEqual(world.asked, [SCOPE_X]);
        assert.equal(scopeRuns(world, SCOPE_X), 1);
    } finally {
        world.done();
    }
});

test('a flush of a view waits for its session scope\'s queued run', async () => {
    const world = scopeWorld(watched('e2e112-flush', []));
    try {
        const terminal = world.lane(TERMINAL_LANE);
        world.say(SESSION_X, askOf('flush', 1));
        world.recaps.turnEnded(tabId(TERMINAL_LANE.tab), [terminal], 'turn-ended');
        await world.recaps.flush(tabId(TERMINAL_LANE.tab));
        assert.equal(scopeRuns(world, SCOPE_X), 1, 'the scope\'s run is stored when the view\'s flush returns');
    } finally {
        world.done();
    }
});
