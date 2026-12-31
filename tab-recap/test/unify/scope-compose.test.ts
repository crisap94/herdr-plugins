import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blankRecap, countOf, instant, must, parseSessionKey, recapRunningOf, textOf, type Attention, type Engine, type Recap } from '@stateforge-labs/session-ledger';
import { scopedRecaps } from '#src/engine/scoped-recaps.ts';
import { composeView, type ScopedRecap } from '#src/recap/application/scope-view.ts';
import { tabId } from '#test/support/ids.ts';
import { SCOPE_X, SCOPE_Y, SESSION_X, TERMINAL_LANE, askOf, scopeWorld, scopesOn } from './scope-world.ts';

const VIEW = tabId(TERMINAL_LANE.tab);

const recapOf = (scope: string, over: Partial<Recap>): Recap => ({ ...blankRecap(tabId(scope)), ...over });

const partOf = (scope: string, rank: number, ran: number, over: Partial<Recap>): ScopedRecap => ({ scope: tabId(scope), rank: countOf(rank), panes: new Map(), recap: recapOf(scope, { at: instant(ran), ...over }), ran: instant(ran) });

test('two scopes in one view: error and backend come from the scope that ran last, null included', () => {
    const failedLater = composeView(VIEW, { recap: null, ran: null }, [
        partOf(SCOPE_X, 1, 1_000, { error: textOf('x failed'), backend: textOf('bx') }),
        partOf(SCOPE_Y, 2, 2_000, { error: textOf('y failed'), backend: textOf('by') }),
    ]);
    assert.deepEqual([failedLater.recap?.error, failedLater.recap?.backend], ['y failed', 'by']);
    const cleanLater = composeView(VIEW, { recap: recapOf(TERMINAL_LANE.tab, { at: instant(500), error: textOf('own failed'), backend: textOf('bo') }), ran: instant(900) }, [
        partOf(SCOPE_X, 1, 2_000, { backend: textOf('bx') }),
    ]);
    assert.deepEqual([cleanLater.recap?.error, cleanLater.recap?.backend], [null, 'bx']);
});

test('a composed view runs while any of its scopes runs', () => {
    const composed = composeView(VIEW, { recap: null, ran: null }, [
        partOf(SCOPE_X, 1, 1_000, {}),
        partOf(SCOPE_Y, 2, 2_000, { running: recapRunningOf(true) }),
    ]);
    assert.equal(composed.recap?.running, recapRunningOf(true));
});

function spied(engine: Engine, heard: [string, Attention | undefined][]): Engine {
    return new Proxy(engine, {
        get: (target, name) => {
            if (name === 'turnEnded') {
                return (...args: Parameters<Engine['turnEnded']>): void => { heard.push([String(args[0]), args[3]]); target.turnEnded(...args); };
            }
            const value: unknown = Reflect.get(target, name);
            return typeof value === 'function' ? value.bind(target) : value;
        },
    });
}

test('a blocked lane passes needs-you to its scope\'s run, an idle one passes none', () => {
    const heard: [string, Attention | undefined][] = [];
    const world = scopeWorld({ ...scopesOn({ name: 'scope-needs' }), recaps: (engine, store) => { store.scopes.enable(); return scopedRecaps(spied(engine, heard), store.scopes); } });
    try {
        world.recaps.turnEnded(VIEW, [world.lane(TERMINAL_LANE, SESSION_X, 'blocked')], 'turn-ended');
        world.recaps.turnEnded(VIEW, [world.lane(TERMINAL_LANE, SESSION_X, 'idle')], 'turn-ended');
        assert.deepEqual(heard, [[SCOPE_X, 'needs-you'], [SCOPE_X, 'none']]);
    } finally {
        world.done();
    }
});

test('the history of a session lane is its scope\'s, and a lane with no session reads the view\'s own', async () => {
    const world = scopeWorld(scopesOn({ name: 'scope-lane-history' }));
    try {
        const x = world.lane(TERMINAL_LANE);
        const bare = world.lane({ ...TERMINAL_LANE, pane: 'w1:p3' }, null, 'idle', 'codex');
        world.say(SESSION_X, askOf('history', 2));
        world.codexSays('own item 001');
        await world.turn(TERMINAL_LANE, [x, bare]);
        const scope = await world.engine.history(tabId(SCOPE_X), must(parseSessionKey(SESSION_X)));
        assert.ok(scope.length > 0);
        assert.deepEqual(await world.recaps.history(VIEW, x), scope);
        const own = await world.engine.history(VIEW, bare.pane);
        assert.ok(own.length > 0);
        assert.deepEqual(await world.recaps.history(VIEW, bare), own);
    } finally {
        world.done();
    }
});
