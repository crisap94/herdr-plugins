import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tabId } from '#test/support/ids.ts';
import { countIn, factText, readBy, shownFacts, type Reader } from '#test/unify/adoption-world.ts';
import { SCOPE_X, SCOPE_Y, SESSION_X, SESSION_Y, askOf, scopeRuns, scopeWorld, scopesOn, type ScopeWorld } from '#test/unify/scope-world.ts';

const SWITCHED = { tab: 'w2C:t1', pane: 'w2C:p1', workspace: 'w2C' };
const OTHER = { tab: 'w29:t1', pane: 'w29:p1', workspace: 'w29' };
const SESSION_Z = 'c3005eba-1111-2222-3333-444455556666';
const SCOPE_Z = `ss:claude:${SESSION_Z}`;
const OWN_FACTS = 5;
const OTHER_FACTS = 3;

const sourceOf = (world: ScopeWorld, session: string): string => join(world.dir, 'projects', '-scope', `${session}.jsonl`);

const textsOf = (reader: Reader, minute: number, n: number): readonly string[] => Array.from({ length: n }, (_, at) => factText(reader, minute, at));

const LEGACY = [...textsOf(SWITCHED, 10, OWN_FACTS), ...textsOf(OTHER, 20, OTHER_FACTS)];

const sorted = (texts: readonly string[]): readonly string[] => [...texts].toSorted();

const ledgerOf = (prompt: string): string => [...prompt.matchAll(/<ledger[^>]*>[\s\S]*?<\/ledger>/g)].map((found) => found[0]).join('\n');

const dupesOf = (texts: readonly string[]): readonly string[] => texts.filter((text, at) => texts.indexOf(text) !== at);

const missingFrom = (texts: readonly string[], within: string | readonly string[]): readonly string[] => texts.filter((text) => !within.includes(text));

const factsIn = (world: ScopeWorld, scope: string): number => countIn(world.store, `SELECT count(*) AS n FROM fact WHERE tab_id = '${scope}'`);

const lanesIn = (world: ScopeWorld, scope: string): number =>
    countIn(world.store, `SELECT count(*) AS n FROM run_task_lane l JOIN run r ON r.id = l.run_id JOIN chapter c ON c.id = r.chapter_id JOIN transcript t ON t.id = l.transcript_id WHERE c.tab_id = '${scope}' AND t.tab_id = '${scope}'`);

const attachedIn = (world: ScopeWorld, scope: string): number => countIn(world.store, `SELECT count(*) AS n FROM transcript WHERE tab_id = '${scope}' AND attached = 1`);

const shadowedOwn = (world: ScopeWorld, scope: string): number =>
    countIn(world.store, `SELECT count(*) AS n FROM origin_shadow s JOIN fact f ON f.id = s.fact_id WHERE s.scope_id = '${scope}' AND f.tab_id = '${SWITCHED.tab}'`);

function closeLongAgo(world: ScopeWorld, scope: string, texts: readonly string[]): void {
    const close = world.store.db.prepare(`UPDATE fact SET state = 'closed', closed_why = 'done', closed_at = 1 WHERE tab_id = ? AND text = ?`);
    texts.forEach((text) => { close.run(scope, text); });
}

async function firstPrompt(world: ScopeWorld, session: string): Promise<string> {
    const at = world.calls.length;
    world.say(session, askOf(`after ${session.slice(0, 4)}`, 1));
    await world.turn(SWITCHED, [world.lane(SWITCHED, session)]);
    return world.calls[at]?.prompt ?? '';
}

function legacyWorld(name: string): ScopeWorld {
    const world = scopeWorld(scopesOn({ name }));
    world.say(SESSION_X, askOf('legacy', 2));
    readBy(world.store, sourceOf(world, SESSION_X), SWITCHED, { from: 0, to: 40, minute: 10, facts: OWN_FACTS });
    readBy(world.store, sourceOf(world, SESSION_X), OTHER, { from: 40, to: 80, minute: 20, facts: OTHER_FACTS });
    world.recaps.sync(tabId(SWITCHED.tab), [world.lane(SWITCHED, SESSION_X)]);
    assert.deepEqual(sorted(shownFacts(world.store, SWITCHED.tab)), sorted(LEGACY), 'the adopted scope shows both origins\' open set once');
    assert.equal(attachedIn(world, SCOPE_X), 1, 'the lane adopted from a real origin is attached, so the brief lists it');
    return world;
}

function switchTo(world: ScopeWorld, session: string): readonly string[] {
    world.recaps.sync(tabId(SWITCHED.tab), [world.lane(SWITCHED, session)]);
    return shownFacts(world.store, SWITCHED.tab);
}

test('a session switch shows the carried open set once', () => {
    const world = legacyWorld('e2e121-once');
    try {
        const after = switchTo(world, SESSION_Y);
        assert.deepEqual(dupesOf(after), [], 'no legacy fact comes back next to its carried copy');
        assert.deepEqual(sorted(after), sorted(LEGACY));
        assert.equal(factsIn(world, SCOPE_Y), LEGACY.length);
        assert.equal(shadowedOwn(world, SCOPE_Y), OWN_FACTS, 'the carry shadows the view\'s own legacy facts it covers');
    } finally {
        world.done();
    }
});

test('the first prompt after a switch carries the ledger and the next view keeps it', async () => {
    const world = legacyWorld('e2e121-ledger');
    try {
        switchTo(world, SESSION_Y);
        assert.ok(lanesIn(world, SCOPE_Y) >= 2, 'the carry run links every carried task to a lane of the new scope');
        assert.equal(attachedIn(world, SCOPE_Y), 0, 'the carry lane has no source yet, so the brief lists no lane for it');
        const runs = scopeRuns(world, SCOPE_Y);
        const ledger = ledgerOf(await firstPrompt(world, SESSION_Y));
        assert.equal(scopeRuns(world, SCOPE_Y), runs + 1, 'the turn ran in the new scope');
        assert.deepEqual(missingFrom(LEGACY, ledger), [], 'every carried open fact is in the first prompt\'s ledger');
        const kept = shownFacts(world.store, SWITCHED.tab);
        assert.deepEqual(missingFrom(LEGACY, kept), [], 'the turn after the switch keeps the carried set');
        assert.deepEqual(dupesOf(kept), []);
    } finally {
        world.done();
    }
});

test('a second switch carries the carried set on, still once and still in the ledger', async () => {
    const world = legacyWorld('e2e121-chain');
    try {
        switchTo(world, SESSION_Y);
        const after = switchTo(world, SESSION_Z);
        assert.deepEqual(dupesOf(after), [], 'a carry of a carry still shadows the legacy facts');
        assert.deepEqual(sorted(after), sorted(LEGACY));
        assert.equal(factsIn(world, SCOPE_Z), LEGACY.length);
        assert.deepEqual(missingFrom(LEGACY, ledgerOf(await firstPrompt(world, SESSION_Z))), []);
        assert.deepEqual(dupesOf(shownFacts(world.store, SWITCHED.tab)), []);
    } finally {
        world.done();
    }
});

test('a fact the old scope closed long ago stays closed after a switch and its legacy task is not listed again', () => {
    const world = legacyWorld('e2e121-closed');
    try {
        const [closed = ''] = textsOf(SWITCHED, 10, 1);
        closeLongAgo(world, SCOPE_X, [closed]);
        const after = switchTo(world, SESSION_Y);
        assert.ok(!after.includes(closed), 'the legacy original of a closed copy does not come back open');
        assert.deepEqual(dupesOf(after), [], 'the legacy task is not listed next to its carried copies');
        assert.deepEqual(sorted(after), sorted(LEGACY.filter((text) => text !== closed)));
        assert.equal(shadowedOwn(world, SCOPE_Y), OWN_FACTS, 'every legacy fact the old scope adopted is shadowed, not only the carried ones');
    } finally {
        world.done();
    }
});

test('a carry with nothing open still shadows the legacy facts the old scope adopted', () => {
    const world = legacyWorld('e2e121-all-closed');
    try {
        closeLongAgo(world, SCOPE_X, LEGACY);
        const after = switchTo(world, SESSION_Y);
        assert.deepEqual(after, [], 'no adopted legacy fact comes back open');
        assert.equal(factsIn(world, SCOPE_Y), 0, 'nothing open is carried');
        assert.equal(shadowedOwn(world, SCOPE_Y), OWN_FACTS);
    } finally {
        world.done();
    }
});

test('a carry with nothing open writes no lane and no imported run', () => {
    const world = scopeWorld(scopesOn({ name: 'e2e121-empty' }));
    try {
        world.recaps.sync(tabId(SWITCHED.tab), [world.lane(SWITCHED, SESSION_X)]);
        switchTo(world, SESSION_Y);
        assert.equal(countIn(world.store, `SELECT count(*) AS n FROM transcript WHERE tab_id = '${SCOPE_Y}'`), 0);
        assert.equal(countIn(world.store, `SELECT count(*) AS n FROM origin_shadow WHERE scope_id = '${SCOPE_Y}'`), 0);
        assert.equal(factsIn(world, SCOPE_Y), 0);
    } finally {
        world.done();
    }
});
