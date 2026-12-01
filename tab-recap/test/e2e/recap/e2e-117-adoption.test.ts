import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { duration, type Pacing, type Shown } from '@stateforge-labs/session-ledger';
import { DisplayedWriter } from '#src/adapters/job/scope-display.ts';
import { scopedVisible } from '#src/engine/scoped-recaps.ts';
import { DEFAULT_CLOSED_LANE_DAYS } from '#src/recap/domain/retention.ts';
import { scratchDir } from '#test/db/support.ts';
import type { ScopeId } from '#src/recap/domain/ids.ts';
import type { FollowedSession } from '#src/recap/domain/lane.ts';
import { paneId, tabId } from '#test/support/ids.ts';
import { laneOn, nextPrompt } from '#test/unify/adopt-golden-world.ts';
import { ADOPT_START, PAIR, PAIR_SESSION, SPLIT, SPLIT_ADOPTED, SPLIT_SESSION, countIn, factText, laneOfReader, pairFixture, readBy, scopeOfSession, shownFacts, splitFixture, storeOnClock, storeWithClock, type Reader } from '#test/unify/adoption-world.ts';
import { SCOPE_START, askOf, scopeWorld, scopesOn, type ScopeWorld } from '#test/unify/scope-world.ts';

const NEW_VIEW = { tab: 'tbf0000000000000000000000000000117', pane: 't17', workspace: 'desk' };

const laneIn = (world: ScopeWorld, reader: Reader, session: string): FollowedSession => world.lane({ ...reader, workspace: reader.tab.split(':')[0] ?? 'desk' }, session);

const sourceOf = (world: ScopeWorld, session: string): string => join(world.dir, 'projects', '-scope', `${session}.jsonl`);

function boundsOf(world: ScopeWorld, session: string, chunks: number): readonly number[] {
    const bounds = [0];
    for (let at = 1; at <= chunks; at += 1) {
        world.say(session, askOf(`chunk ${at}`, 1));
        bounds.push(statSync(sourceOf(world, session)).size);
    }
    return bounds;
}

const scopeCursor = (world: ScopeWorld, scope: string): number => countIn(world.store, `SELECT max(cursor) AS n FROM transcript WHERE tab_id = '${scope}'`);

test('the first run reads from the furthest cursor', async () => {
    const world = scopeWorld(scopesOn({ name: 'e2e117-cursor' }));
    try {
        const bounds = boundsOf(world, SPLIT_SESSION, 6);
        splitFixture(world.store, sourceOf(world, SPLIT_SESSION), bounds);
        world.say(SPLIT_SESSION, askOf('fresh', 1));
        const lane = laneIn(world, NEW_VIEW, SPLIT_SESSION);
        world.recaps.sync(tabId(NEW_VIEW.tab), [lane]);
        const scope = scopeOfSession(SPLIT_SESSION);
        assert.equal(scopeCursor(world, scope), bounds[6], 'the scope starts at w2A:t1\'s cursor, the furthest, not w2C:t1\'s, the newest');
        await world.turn(NEW_VIEW, [lane]);
        assert.equal(world.calls.length, 1);
        assert.equal(countIn(world.store, `SELECT rr.from_cursor AS n FROM run_read rr JOIN run r ON r.id = rr.run_id JOIN chapter c ON c.id = r.chapter_id WHERE c.tab_id = '${scope}' AND r.cause <> 'imported'`), bounds[6]);
        assert.match(world.calls[0]?.prompt ?? '', /fresh item 001/);
        assert.doesNotMatch(world.calls[0]?.prompt ?? '', /chunk 6 item/);
    } finally {
        world.done();
    }
});

test('both views show the whole open set after adoption', () => {
    const world = scopeWorld(scopesOn({ name: 'e2e117-pair' }));
    try {
        pairFixture(world.store, sourceOf(world, PAIR_SESSION));
        world.recaps.sync(tabId(PAIR.tui.tab), [laneIn(world, PAIR.tui, PAIR_SESSION)]);
        world.recaps.sync(tabId(PAIR.desk.tab), [laneIn(world, PAIR.desk, PAIR_SESSION)]);
        const tui = shownFacts(world.store, PAIR.tui.tab);
        assert.equal(tui.length, 15);
        assert.equal(new Set(tui).size, tui.length, 'each fact once');
        assert.deepEqual(shownFacts(world.store, PAIR.desk.tab).toSorted(), tui.toSorted());
        for (const view of [PAIR.tui, PAIR.desk]) {
            const shared = world.store.sessionHistory.sharedFor(tabId(view.tab), [paneId(view.pane)]);
            assert.deepEqual(shared.flatMap((lane) => lane.origins.map((origin) => origin.tab)), [], 'no shared block for an adopted origin');
        }
    } finally {
        world.done();
    }
});

test('split: after adoption each fact appears once', () => {
    const world = scopeWorld(scopesOn({ name: 'e2e117-split' }));
    try {
        splitFixture(world.store, sourceOf(world, SPLIT_SESSION));
        world.recaps.sync(tabId(SPLIT.w29.tab), [laneIn(world, SPLIT.w29, SPLIT_SESSION)]);
        const shown = shownFacts(world.store, SPLIT.w29.tab);
        assert.equal(new Set(shown).size, shown.length, 'no fact twice');
        assert.equal(shown.length, SPLIT_ADOPTED);
        assert.ok(!shown.some((text) => text.startsWith(`${SPLIT.w29.tab} minute 30`)), 'the shadowed overlap facts show only through their adopted twin');
    } finally {
        world.done();
    }
});

test('split: a legacy task with a fact opened after adoption stays shown', () => {
    const world = scopeWorld(scopesOn({ name: 'e2e117-later' }));
    try {
        splitFixture(world.store, sourceOf(world, SPLIT_SESSION));
        world.recaps.sync(tabId(SPLIT.w29.tab), [laneIn(world, SPLIT.w29, SPLIT_SESSION)]);
        readBy(world.store, sourceOf(world, SPLIT_SESSION), SPLIT.w29, { from: 300, to: 350, minute: 70, facts: 1 });
        const shown = shownFacts(world.store, SPLIT.w29.tab);
        assert.ok(shown.includes(factText(SPLIT.w29, 70, 0)), shown.join('\n'));
    } finally {
        world.done();
    }
});

const watching = (scope: ScopeId): Shown => (scope === PAIR.tui.tab ? 'shown' : 'hidden');

test('the imported run does not defer the first real run', async () => {
    const smart: Pacing = { kind: 'smart', quiet: duration(600_000), maxWait: duration(3_600_000) };
    const world = scopeWorld(scopesOn({ name: 'e2e117-paced', pacing: smart, visible: (store) => scopedVisible(watching, store.scopes) }));
    try {
        pairFixture(world.store, sourceOf(world, PAIR_SESSION), SCOPE_START - 1_500_000, boundsOf(world, PAIR_SESSION, 2));
        const lane = laneIn(world, PAIR.tui, PAIR_SESSION);
        world.recaps.sync(tabId(PAIR.tui.tab), [lane]);
        world.say(PAIR_SESSION, askOf('paced', 1));
        world.recaps.turnEnded(tabId(PAIR.tui.tab), [lane], 'turn-ended');
        assert.deepEqual(world.logs.filter((line) => line.includes('deferred')), []);
        await world.engine.flushAll();
        assert.deepEqual(world.asked, [scopeOfSession(PAIR_SESSION)]);
    } finally {
        world.done();
    }
});

test('a restart keeps the pin and the views', async () => {
    const world = scopeWorld(scopesOn({ name: 'e2e117-restart' }));
    try {
        pairFixture(world.store, sourceOf(world, PAIR_SESSION));
        world.recaps.sync(tabId(PAIR.tui.tab), [laneIn(world, PAIR.tui, PAIR_SESSION)]);
        world.recaps.sync(tabId(PAIR.desk.tab), [laneIn(world, PAIR.desk, PAIR_SESSION)]);
        const scope = tabId(scopeOfSession(PAIR_SESSION));
        assert.deepEqual(world.store.scopes.pinOf(scope), { view: PAIR.tui.tab, pane: PAIR.tui.pane });
        const again = storeWithClock(world.path, SCOPE_START);
        try {
            again.scopes.enable();
            assert.deepEqual(again.scopes.pinOf(scope), { view: PAIR.tui.tab, pane: PAIR.tui.pane }, 'the pin survives the restart');
            again.scopes.attach(tabId(PAIR.desk.tab), [laneOfReader(PAIR.desk, PAIR_SESSION)]);
            assert.deepEqual(again.scopes.pinOf(scope), { view: PAIR.tui.tab, pane: PAIR.tui.pane }, 'a later follow does not move it');
            const seat = laneOn({ tab: scope, pane: PAIR_SESSION, workspace: 'w1' }, PAIR_SESSION);
            const prompt = await nextPrompt(again, scope, seat, sourceOf(world, PAIR_SESSION), (inner) => new DisplayedWriter(inner, again.scopes));
            assert.match(prompt, /<tab id="w2Q:t1" /);
            assert.match(prompt, /pane="w2Q:p1"/);
        } finally {
            again.close();
        }
    } finally {
        world.done();
    }
});

test('a closed lane stays in the view\'s list across a restart until closedLaneDays, and last_seen moves once a minute', () => {
    const dir = scratchDir('e2e117-lanes');
    const path = join(dir, 'tab-recap.db');
    const view = tabId(PAIR.tui.tab);
    const scope = scopeOfSession(PAIR_SESSION);
    const fresh = scopeOfSession(SPLIT_SESSION);
    const lane = (): unknown => world.db.prepare('SELECT last_seen AS seen, closed_at AS closed FROM scope_lane WHERE scope_id = ?').get(scope);
    let now = ADOPT_START;
    let world = storeOnClock(path, () => now);
    try {
        pairFixture(world, join(dir, 'projects', '-scope', `${PAIR_SESSION}.jsonl`));
        world.scopes.enable();
        const follows = [laneOfReader(PAIR.tui, PAIR_SESSION)];
        world.scopes.attach(view, follows);
        now += 30_000;
        world.scopes.attach(view, follows);
        assert.deepEqual(lane(), { seen: ADOPT_START, closed: null }, 'inside a minute last_seen stays');
        now += 40_000;
        world.scopes.attach(view, follows);
        assert.deepEqual(lane(), { seen: ADOPT_START + 70_000, closed: null }, 'after a minute last_seen moves');
        world.scopes.attach(view, []);
        assert.deepEqual(lane(), { seen: ADOPT_START + 70_000, closed: now }, 'the detach sets closed_at');
        const closedAt = now;
        world.close();
        now = closedAt + 86_400_000;
        world = storeOnClock(path, () => now);
        world.scopes.enable();
        world.scopes.attach(view, [laneOfReader({ tab: PAIR.tui.tab, pane: 'w2Q:p2' }, SPLIT_SESSION)]);
        assert.deepEqual(world.scopes.scopesOf(view).map((one) => one.scope), [fresh, scope], 'the closed scope follows the live one after a restart');
        world.close();
        now = closedAt + (DEFAULT_CLOSED_LANE_DAYS + 1) * 86_400_000;
        world = storeOnClock(path, () => now);
        world.scopes.enable();
        world.scopes.attach(view, [laneOfReader({ tab: PAIR.tui.tab, pane: 'w2Q:p2' }, SPLIT_SESSION)]);
        assert.deepEqual(world.scopes.scopesOf(view).map((one) => one.scope), [fresh], 'past closedLaneDays it leaves the list');
    } finally {
        world.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
