import { test } from 'node:test';
import assert from 'node:assert/strict';
import { duration, instant, must, parseSessionKey, textOf } from '@stateforge-labs/session-ledger';
import { ScopedRecords, scopedStore, taskResolver } from '#src/adapters/db/scoped-reads.ts';
import { RunAttemptRows } from '#src/adapters/db/run-attempts.ts';
import type { Store } from '#src/adapters/db/database.ts';
import { refreshWithin } from '#src/daemon/refresh-status.ts';
import { knownOr } from '#src/ports/guarded-reads.ts';
import { ExpandedModel } from '#src/recap/application/expanded-view.ts';
import { resolveSource } from '#src/recap/application/handoff-source.ts';
import { freshnessOf } from '#src/recap/application/freshness-block.ts';
import { registryWith } from '#test/fakes/transcript-registry.ts';
import { blankRecap, hasRecap } from '@stateforge-labs/session-ledger';
import type { ScopeId } from '#src/recap/domain/ids.ts';
import { agentKind, paneId, tabId } from '#test/support/ids.ts';
import { SCOPE_X, SCOPE_Y, SESSION_X, SESSION_Y, TERMINAL_LANE, askOf, scopeWorld, scopesOn, type ScopeWorld } from '#test/unify/scope-world.ts';

const VIEW = tabId(TERMINAL_LANE.tab);
const PANE = paneId(TERMINAL_LANE.pane);

async function oneTurn(world: ScopeWorld, prefix: string): Promise<void> {
    const lane = world.lane(TERMINAL_LANE);
    world.say(SESSION_X, askOf(prefix, 2));
    await world.turn(TERMINAL_LANE, [lane]);
}

function modelOver(store: Store, asked: ScopeId[]): ExpandedModel {
    const scoped = scopedStore(store);
    return new ExpandedModel({
        records: scoped.records, ledger: scoped.ledger, stories: scoped.stories, session: scoped.session, boundaries: scoped.boundaries,
        curate: () => ({ curate: (tab) => { asked.push(tab); return Promise.resolve({ kind: 'ok', value: { tab, outcome: 'ran' } }); } }), edits: () => [], resolve: taskResolver(scoped),
    });
}

test('a failed scope run is the view\'s refresh error', async () => {
    const world = scopeWorld(scopesOn({ name: 'scoped-refresh' }));
    try {
        await oneTurn(world, 'good');
        world.failNext();
        world.failNext();
        await oneTurn(world, 'bad');
        assert.equal(knownOr(world.store.records.readRecap(VIEW), null), null, 'the view holds no row of its own');
        assert.equal(await refreshWithin(Promise.resolve(), scopedStore(world.store).records, VIEW, duration(1_000)), 'failed');
    } finally {
        world.done();
    }
});

test('a scope task\'s story reaches the expanded view', async () => {
    const world = scopeWorld(scopesOn({ name: 'scoped-story' }));
    try {
        await oneTurn(world, 'story');
        world.store.stories.keep({ task: { scope: tabId(SCOPE_X), key: textOf('t1') }, at: instant(world.clock.at + 1), language: textOf('en') }, { story: textOf('The reader got wired.'), merges: [] });
        const read = modelOver(world.store, []).read(VIEW, null, instant(world.clock.at + 2));
        assert.equal(read.tasks[0]?.story?.text, 'The reader got wired.');
        assert.ok((read.tasks.at(0)?.facts.length ?? 0) > 0);
    } finally {
        world.done();
    }
});

test('a view with only scope rows reads as a recap through the scoped store only', async () => {
    const world = scopeWorld(scopesOn({ name: 'scoped-rewrite' }));
    try {
        await oneTurn(world, 'rewrite');
        world.store.views.writeTab({ tab: VIEW, column: null, lanes: [{ pane: PANE, agent: agentKind('claude'), status: textOf('idle'), title: null, cwd: null }], at: instant(world.clock.at) });
        assert.equal(hasRecap(knownOr(world.store.records.readRecap(VIEW), null) ?? blankRecap(VIEW)), false, 'the raw rows hold nothing to rewrite');
        assert.equal(hasRecap(knownOr(scopedStore(world.store).records.readRecap(VIEW), null) ?? blankRecap(VIEW)), true);
    } finally {
        world.done();
    }
});

test('the desktop printer resolves the pane in the composed recap', async () => {
    const world = scopeWorld(scopesOn({ name: 'scoped-printer' }));
    try {
        await oneTurn(world, 'printer');
        const recap = knownOr(scopedStore(world.store).records.readRecap(VIEW), null);
        const cursor = recap?.sessions.find((candidate) => candidate.key === TERMINAL_LANE.pane) ?? null;
        assert.ok(cursor !== null, 'the cursor lookup finds the pane');
        assert.ok(cursor.transcript.endsWith(`${SESSION_X}.jsonl`));
        assert.ok(cursor.cursor > 0);
    } finally {
        world.done();
    }
});

test('handoff reads the scope\'s open facts for a session lane', async () => {
    const world = scopeWorld(scopesOn({ name: 'scoped-handoff' }));
    try {
        await oneTurn(world, 'handoff');
        const scoped = scopedStore(world.store);
        const found = resolveSource('live', { tab: VIEW, pane: PANE }, { lanes: [{ tab: VIEW, pane: PANE }], records: scoped.records, ledger: scoped.ledger, now: instant(world.clock.at) });
        const open = knownOr(world.store.ledger.openOf({ scope: tabId(SCOPE_X), key: textOf('t1') }), []).map((fact) => fact.id).toSorted();
        assert.equal(open.length, 2);
        assert.ok(found.kind === 'found');
        assert.deepEqual(found.facts.map((fact) => fact.id).toSorted(), open, 'the scope\'s open facts');
    } finally {
        world.done();
    }
});

test('a curate request for a scope task names the scope', async () => {
    const world = scopeWorld(scopesOn({ name: 'scoped-curate' }));
    try {
        const first = world.lane(TERMINAL_LANE);
        const second = world.lane({ ...TERMINAL_LANE, pane: 'w1:p2' }, SESSION_Y);
        world.say(SESSION_X, askOf('curate x', 1));
        world.say(SESSION_Y, askOf('curate y', 1));
        await world.turn(TERMINAL_LANE, [first, second]);
        const asked: ScopeId[] = [];
        const read = modelOver(world.store, asked).read(VIEW, null, instant(world.clock.at + 1));
        assert.equal(read.tasks.length, 2);
        assert.deepEqual(asked.toSorted(), [SCOPE_X, SCOPE_Y].toSorted());
    } finally {
        world.done();
    }
});

test('a handoff from a view with only scope rows is fresh, not ledger-empty', async () => {
    const world = scopeWorld(scopesOn({ name: 'scoped-freshness' }));
    try {
        await oneTurn(world, 'fresh');
        assert.equal(knownOr(world.store.records.lastRunOf(VIEW), null), null, 'the view has no run of its own');
        const input = { tab: VIEW, agent: agentKind('claude'), source: null, cursor: null, status: 'idle', refresh: 'not-requested' } as const;
        const outcome = await freshnessOf({ records: scopedStore(world.store).records, transcripts: registryWith({}), unreported: () => undefined }, input);
        assert.ok(outcome.kind === 'fresh', outcome.kind);
        assert.equal(outcome.freshness.lastRun.at, knownOr(world.store.records.lastRunOf(tabId(SCOPE_X)), null)?.at);
    } finally {
        world.done();
    }
});

test('the history of a session lane is its scope\'s, and a view\'s own while the book is inert', async () => {
    const world = scopeWorld(scopesOn({ name: 'scoped-history' }));
    const inert = scopeWorld({ name: 'scoped-history-inert' });
    try {
        await oneTurn(world, 'history');
        const scope = world.store.ledger.historyOf(tabId(SCOPE_X), must(parseSessionKey(SESSION_X)));
        assert.ok(scope.length > 0);
        assert.deepEqual(world.store.ledger.historyOf(VIEW, PANE), [], 'the view holds no fact of its own');
        assert.deepEqual(scopedStore(world.store).ledger.historyOf(VIEW, PANE), scope);
        await oneTurn(inert, 'inert');
        const own = inert.store.ledger.historyOf(VIEW, PANE);
        assert.ok(own.length > 0);
        assert.deepEqual(scopedStore(inert.store).ledger.historyOf(VIEW, PANE), own);
    } finally {
        world.done();
        inert.done();
    }
});

test('stories read and kept by a composed task id reach the scope\'s task', async () => {
    const world = scopeWorld(scopesOn({ name: 'scoped-composed-story' }));
    try {
        const first = world.lane(TERMINAL_LANE);
        const second = world.lane({ ...TERMINAL_LANE, pane: 'w1:p2' }, SESSION_Y);
        world.say(SESSION_X, askOf('story x', 1));
        world.say(SESSION_Y, askOf('story y', 1));
        await world.turn(TERMINAL_LANE, [first, second]);
        const composed = new ScopedRecords(world.store.records, world.store.scopes, new RunAttemptRows(world.store.db)).composed(VIEW);
        assert.ok(!('kind' in composed));
        const idOf = (scope: string): string => [...composed.ids].find(([, real]) => real.scope === scope)?.[0] ?? '';
        assert.match(idOf(SCOPE_Y), /^\d+\.t1$/);
        world.store.stories.keep({ task: { scope: tabId(SCOPE_Y), key: textOf('t1') }, at: instant(world.clock.at + 1), language: textOf('en') }, { story: textOf('Y got a story.'), merges: [] });
        const stories = scopedStore(world.store).stories;
        assert.equal(stories.read(VIEW, textOf(idOf(SCOPE_Y)))?.text, 'Y got a story.');
        stories.keep({ task: { scope: VIEW, key: textOf(idOf(SCOPE_X)) }, at: instant(world.clock.at + 2), language: textOf('en') }, { story: textOf('X got a story.'), merges: [] });
        assert.equal(world.store.stories.read(tabId(SCOPE_X), textOf('t1'))?.text, 'X got a story.');
    } finally {
        world.done();
    }
});

test('the scope that ran last gives the view its error: a stale legacy failure does not outlive a later good scope run', async () => {
    const world = scopeWorld(scopesOn({ name: 'scoped-stale-error' }));
    try {
        const x = world.lane(TERMINAL_LANE);
        const bare = world.lane({ ...TERMINAL_LANE, pane: 'w1:p3' }, null, 'idle', 'codex');
        world.codexSays('legacy item 001');
        world.failNext();
        await world.turn(TERMINAL_LANE, [x, bare]);
        assert.notEqual(knownOr(world.store.records.readRecap(VIEW), null)?.error ?? null, null, 'the view\'s own run failed');
        world.say(SESSION_X, askOf('later', 1));
        await world.turn(TERMINAL_LANE, [x]);
        assert.equal(await refreshWithin(Promise.resolve(), scopedStore(world.store).records, VIEW, duration(1_000)), 'refreshed');
    } finally {
        world.done();
    }
});

test('a scope that failed after the view\'s own good run is the view\'s error', async () => {
    const world = scopeWorld(scopesOn({ name: 'scoped-late-failure' }));
    try {
        const x = world.lane(TERMINAL_LANE);
        const bare = world.lane({ ...TERMINAL_LANE, pane: 'w1:p3' }, null, 'idle', 'codex');
        world.say(SESSION_X, askOf('early', 1));
        await world.turn(TERMINAL_LANE, [x, bare]);
        world.codexSays('own item 001');
        await world.turn(TERMINAL_LANE, [x, bare]);
        world.say(SESSION_X, askOf('late', 1));
        world.failNext();
        await world.turn(TERMINAL_LANE, [x, bare]);
        assert.equal(await refreshWithin(Promise.resolve(), scopedStore(world.store).records, VIEW, duration(1_000)), 'failed');
    } finally {
        world.done();
    }
});

test('the last run of a view is its newest scope run', async () => {
    const world = scopeWorld(scopesOn({ name: 'scoped-last-run' }));
    try {
        const x = world.lane(TERMINAL_LANE);
        const y = world.lane({ ...TERMINAL_LANE, pane: 'w1:p2' }, SESSION_Y);
        world.say(SESSION_X, askOf('first', 1));
        await world.turn(TERMINAL_LANE, [x, y]);
        world.say(SESSION_Y, askOf('second', 1));
        await world.turn(TERMINAL_LANE, [x, y]);
        const ranOf = (scope: string): number => knownOr(world.store.records.lastRunOf(tabId(scope)), null)?.at ?? 0;
        const [ranX, ranY] = [ranOf(SCOPE_X), ranOf(SCOPE_Y)];
        assert.ok(ranX > 0 && ranY > ranX);
        assert.equal(knownOr(scopedStore(world.store).records.lastRunOf(VIEW), null)?.at, ranY);
    } finally {
        world.done();
    }
});
