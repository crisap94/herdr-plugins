import { test } from 'node:test';
import assert from 'node:assert/strict';
import { instant } from '@stateforge-labs/session-ledger';
import type { SharedLane, SharedOrigin } from '#src/ports/session-history.ts';
import { paneId, tabId } from '#test/support/ids.ts';
import { dumpOf, sameRows } from '#test/unify/store-dump.ts';
import {
    BASE_AT, SESSION, MIXED, MIRROR_ORIGIN, MIRROR_VIEW, PAIR_ORIGIN, PAIR_ORIGIN_FACTS, PAIR_VIEW, SPLIT_DESKTOP, claim, crowdFixture, mirroredPair, mixedFixture, pairFixture, sharedWorld, sourceOf, spoilOpenFacts, splitFixture, step, add,
} from '#test/unify/shared-world.ts';

const originsOf = (lanes: readonly SharedLane[]): readonly SharedOrigin[] => lanes.flatMap((lane) => lane.origins);
const tabsOf = (lanes: readonly SharedLane[]): readonly string[] => originsOf(lanes).map((origin) => origin.tab);
const textsOf = (lanes: readonly SharedLane[]): readonly string[] => originsOf(lanes).flatMap((origin) => origin.tasks.flatMap((task) => task.facts.map((fact) => fact.text)));

test('every other tab of the session, newest reader first', () => {
    const world = sharedWorld();
    try {
        splitFixture(world.store);
        const lanes = world.store.sessionHistory.sharedFor(tabId(SPLIT_DESKTOP), [paneId('t19')]);
        assert.deepEqual(tabsOf(lanes), ['w2A:t1', 'w29:t1']);
        assert.deepEqual(lanes.map((lane) => lane.pane), ['t19']);
        assert.deepEqual(originsOf(lanes).map((origin) => origin.host), ['terminal', 'terminal']);
        assert.deepEqual(originsOf(lanes).map((origin) => origin.tasks.map((task) => task.name)), [['Newest reader'], ['Older reader']]);
        const fromTerminal = world.store.sessionHistory.sharedFor(tabId('w29:t1'), [paneId('w29:p1')]);
        assert.deepEqual(tabsOf(fromTerminal), ['w2A:t1', SPLIT_DESKTOP]);
    } finally {
        world.done();
    }
});

test('retired chapters stay out', () => {
    const world = sharedWorld();
    try {
        splitFixture(world.store);
        assert.deepEqual(tabsOf(world.store.sessionHistory.sharedFor(tabId(SPLIT_DESKTOP), [paneId('t19')])), ['w2A:t1', 'w29:t1']);
        world.store.retention.retire(tabId('w29:t1'), instant(BASE_AT));
        world.tick();
        assert.deepEqual(tabsOf(world.store.sessionHistory.sharedFor(tabId(SPLIT_DESKTOP), [paneId('t19')])), ['w2A:t1']);
    } finally {
        world.done();
    }
});

test('a fact born from another session\'s bytes is not shown', () => {
    const world = sharedWorld();
    try {
        mixedFixture(world.store);
        const lanes = world.store.sessionHistory.sharedFor(tabId(MIXED.view), [paneId(MIXED.viewPane)]);
        assert.deepEqual(tabsOf(lanes), [MIXED.tab]);
        assert.deepEqual(textsOf(lanes), ['born from both sessions']);
        const open = world.store.ledger.openOf({ scope: tabId(MIXED.tab), key: 'both' as never });
        assert.deepEqual(Array.isArray(open) ? open.map((fact) => fact.text).toSorted((a, b) => a.localeCompare(b)) : open, ['born from both sessions', 'born from session B only']);
    } finally {
        world.done();
    }
});

test('caps and the more count', () => {
    const world = sharedWorld();
    try {
        pairFixture(world.store);
        const [task] = originsOf(world.store.sessionHistory.sharedFor(tabId(PAIR_VIEW.tab), [paneId(PAIR_VIEW.pane)])).flatMap((origin) => origin.tasks);
        assert.ok(task !== undefined);
        const counted = (section: string): number => task.facts.filter((fact) => fact.section === section).length;
        assert.deepEqual({ goal: counted('goal'), needs: counted('needs'), now: counted('now'), decisions: counted('decisions'), next: counted('next'), rules: counted('rules') }, { goal: 1, needs: 3, now: 3, decisions: 3, next: 5, rules: 3 });
        assert.equal(task.facts.length, 18);
        assert.equal(task.more, PAIR_ORIGIN_FACTS - task.facts.length);
        assert.equal(PAIR_ORIGIN_FACTS, 319);
    } finally {
        world.done();
    }
});

test('at most three origins, newest reader first, and two tasks from each', () => {
    const world = sharedWorld();
    try {
        crowdFixture(world.store);
        const origins = originsOf(world.store.sessionHistory.sharedFor(tabId(PAIR_VIEW.tab), [paneId(PAIR_VIEW.pane)]));
        assert.deepEqual(origins.map((origin) => origin.tab), ['w31:t1', 'w32:t1', 'w33:t1']);
        assert.deepEqual(origins.map((origin) => origin.tasks.map((task) => task.name)), [['Crowd one A', 'Crowd one B'], ['Crowd two'], ['Crowd three']]);
        assert.ok(!origins.some((origin) => origin.tab === PAIR_ORIGIN.tab));
    } finally {
        world.done();
    }
});

test('a lane resolves through a detached row', () => {
    const world = sharedWorld();
    try {
        pairFixture(world.store);
        world.store.db.prepare("UPDATE transcript SET attached = 0 WHERE tab_id = ? AND pane = 't19'").run(PAIR_VIEW.tab);
        const left = world.store.db.prepare('SELECT COUNT(*) AS n FROM transcript WHERE tab_id = ? AND attached = 1').get(PAIR_VIEW.tab) as { n: number };
        assert.equal(left.n, 0);
        assert.deepEqual(tabsOf(world.store.sessionHistory.sharedFor(tabId(PAIR_VIEW.tab), [paneId(PAIR_VIEW.pane)])), [PAIR_ORIGIN.tab]);
    } finally {
        world.done();
    }
});

test('an origin of either host is listed', () => {
    const world = sharedWorld();
    try {
        pairFixture(world.store);
        step(world.store, { tab: 'w29:t1', at: BASE_AT - 5_000_000, lanes: [{ pane: 'w29:p1', source: sourceOf('-home-u-other'), cursor: 90_000_000 }], tasks: [{ key: 'side', name: 'Side work', ops: [add('now', 'second terminal origin')] }] });
        claim(world.store, 'w29:t1', 'terminal');
        const desktop = originsOf(world.store.sessionHistory.sharedFor(tabId(PAIR_VIEW.tab), [paneId(PAIR_VIEW.pane)]));
        assert.deepEqual(desktop.map((origin) => [origin.tab, origin.host]), [[PAIR_ORIGIN.tab, 'terminal'], ['w29:t1', 'terminal']]);
        const terminal = originsOf(world.store.sessionHistory.sharedFor(tabId(PAIR_ORIGIN.tab), [paneId(PAIR_ORIGIN.pane)]));
        assert.deepEqual(terminal.map((origin) => [origin.tab, origin.host]), [[PAIR_VIEW.tab, 'desktop'], ['w29:t1', 'terminal']]);
    } finally {
        world.done();
    }
});

test('nothing is written', () => {
    const world = sharedWorld();
    try {
        pairFixture(world.store);
        mirroredPair(world.store);
        splitFixture(world.store);
        mixedFixture(world.store);
        world.store.checkpoint();
        const before = dumpOf(world.path);
        const changes = (): number => (world.store.db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
        const counted = changes();
        const reads: readonly (readonly [string, string])[] = [[PAIR_VIEW.tab, PAIR_VIEW.pane], [MIRROR_VIEW.tab, MIRROR_VIEW.pane], [MIRROR_ORIGIN.tab, MIRROR_ORIGIN.pane], [SPLIT_DESKTOP, 't19'], [MIXED.view, MIXED.viewPane]];
        for (let round = 0; round < 10; round += 1) {
            world.tick();
            for (const [tab, pane] of reads) {
                world.store.sessionHistory.sharedFor(tabId(tab), [paneId(pane)]);
            }
        }
        assert.equal(changes(), counted);
        world.store.checkpoint();
        const after = dumpOf(world.path);
        assert.deepEqual(Object.keys(after.tables), Object.keys(before.tables));
        assert.deepEqual(sameRows(before, after, Object.keys({ ...before.tables, ...after.tables })), []);
    } finally {
        world.done();
    }
});

test('an origin disappears only with its tab', () => {
    const world = sharedWorld();
    try {
        pairFixture(world.store);
        const shared = (): readonly string[] => tabsOf(world.store.sessionHistory.sharedFor(tabId(PAIR_VIEW.tab), [paneId(PAIR_VIEW.pane)]));
        assert.deepEqual(shared(), [PAIR_ORIGIN.tab]);
        world.tick();
        assert.deepEqual(shared(), [PAIR_ORIGIN.tab]);
        world.store.retention.remove(tabId(PAIR_ORIGIN.tab));
        world.tick();
        assert.deepEqual(shared(), []);
    } finally {
        world.done();
    }
});

test('a view read again within the cache window is served from the cache, and read again after it', () => {
    const world = sharedWorld();
    try {
        pairFixture(world.store);
        const shared = (): readonly string[] => tabsOf(world.store.sessionHistory.sharedFor(tabId(PAIR_VIEW.tab), [paneId(PAIR_VIEW.pane)]));
        assert.deepEqual(shared(), [PAIR_ORIGIN.tab]);
        world.store.retention.remove(tabId(PAIR_ORIGIN.tab));
        world.clock.at += 4_000;
        assert.deepEqual(shared(), [PAIR_ORIGIN.tab]);
        world.clock.at += 1_000;
        assert.deepEqual(shared(), []);
    } finally {
        world.done();
    }
});

test('a bad row in another tab shares nothing and is read again next time', () => {
    const world = sharedWorld();
    try {
        pairFixture(world.store);
        const shared = (): readonly string[] => tabsOf(world.store.sessionHistory.sharedFor(tabId(PAIR_VIEW.tab), [paneId(PAIR_VIEW.pane)]));
        spoilOpenFacts(world.store, PAIR_ORIGIN.tab);
        assert.deepEqual(shared(), []);
        world.store.db.exec('PRAGMA ignore_check_constraints = ON');
        world.store.db.prepare("UPDATE fact SET section = 'now' WHERE tab_id = ? AND section = 'bogus'").run(PAIR_ORIGIN.tab);
        world.store.db.exec('PRAGMA ignore_check_constraints = OFF');
        assert.deepEqual(shared(), [PAIR_ORIGIN.tab]);
    } finally {
        world.done();
    }
});

test('a session scope is never an origin', () => {
    const world = sharedWorld();
    try {
        pairFixture(world.store);
        step(world.store, { tab: `ss:claude:${SESSION}`, at: BASE_AT - 1_000_000, lanes: [{ pane: SESSION, source: sourceOf('-home-u-shop'), cursor: 116_000_000 }], tasks: [{ key: 't1', name: 'Scope work', ops: [add('now', 'scope fact')] }] });
        assert.deepEqual(tabsOf(world.store.sessionHistory.sharedFor(tabId(PAIR_VIEW.tab), [paneId(PAIR_VIEW.pane)])), [PAIR_ORIGIN.tab]);
        assert.deepEqual(tabsOf(world.store.sessionHistory.sharedFor(tabId(PAIR_ORIGIN.tab), [paneId(PAIR_ORIGIN.pane)])), [PAIR_VIEW.tab]);
    } finally {
        world.done();
    }
});
