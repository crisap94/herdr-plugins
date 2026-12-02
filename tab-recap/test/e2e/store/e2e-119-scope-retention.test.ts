import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { countOf, instant, textOf, type Instant } from '@stateforge-labs/session-ledger';
import type { Store } from '#src/adapters/db/database.ts';
import { forgetClosedTabs as sweepWithSystemClock } from '#src/daemon/retention.ts';
import { forgetClosedTabs } from '#src/recap/application/retention.ts';
import { scratchDir } from '#test/db/support.ts';
import { tabId } from '#test/support/ids.ts';
import { countIn, laneOfReader, readBy, scopeOfSession, storeOnClock, storeWithClock } from '#test/unify/adoption-world.ts';

const DAY = 86_400_000;
const KEEP = 30;
const SESSION = '75e0f2c4-1111-2222-3333-444455556666';
const SCOPE = scopeOfSession(SESSION);
const ORIGIN = { tab: 'w10:t1', pane: 'w10:p1' };
const BYTES = 'x'.repeat(400);

interface Kept {
    readonly dir: string;
    readonly path: string;
    readonly source: string;
}

function adoptedLongAgo(name: string, then: number): Kept {
    const dir = scratchDir(name);
    const path = join(dir, 'tab-recap.db');
    const source = join(dir, 'projects', '-keep', `${SESSION}.jsonl`);
    mkdirSync(dirname(source), { recursive: true });
    writeFileSync(source, BYTES);
    utimesSync(source, new Date(then), new Date(then));
    const store = storeWithClock(path, then);
    readBy(store, source, ORIGIN, { from: 0, to: BYTES.length, minute: 0, facts: 3, start: then - 3_600_000 });
    store.scopes.enable();
    store.scopes.attach(tabId(ORIGIN.tab), [laneOfReader(ORIGIN, SESSION)]);
    store.close();
    return { dir, path, source };
}

function sweep(store: Store, at: number): void {
    forgetClosedTabs({ retention: store.retention, closures: store.scopeRetention.wrap(store.closedLanes, () => countOf(KEEP)), clock: { now: (): Instant => instant(at) }, days: () => countOf(KEEP), log: (): void => undefined });
}

const tabRows = (store: Store, tab: string): number => countIn(store, `SELECT count(*) AS n FROM tab WHERE id = '${tab}'`);

const SCOPE_ROWS = ['scope_lane', 'session_origin', 'origin_shadow', 'adopted_fact', 'session_scope'];

test('a scope a view still shows is kept past keepDays', () => {
    const then = Date.parse('2026-09-01T10:00:00Z');
    const later = then + (KEEP + 5) * DAY;
    const kept = adoptedLongAgo('e2e119-shown', then);
    const store = storeWithClock(kept.path, later);
    try {
        store.scopes.enable();
        store.scopes.attach(tabId(ORIGIN.tab), [laneOfReader(ORIGIN, SESSION)]);
        sweep(store, later);
        assert.equal(tabRows(store, SCOPE), 1, 'the scope survives');
        assert.equal(tabRows(store, ORIGIN.tab), 1, 'its origin survives');
    } finally {
        store.close();
        rmSync(kept.dir, { recursive: true, force: true });
    }
});

test('both hosts blind for keepDays: a scope whose transcript grew is kept', () => {
    const then = Date.parse('2026-09-01T10:00:00Z');
    const later = then + (KEEP + 5) * DAY;
    const kept = adoptedLongAgo('e2e119-grew', then);
    appendFileSync(kept.source, 'more bytes the agent wrote');
    utimesSync(kept.source, new Date(later - DAY), new Date(later - DAY));
    const store = storeWithClock(kept.path, later);
    try {
        sweep(store, later);
        assert.equal(tabRows(store, SCOPE), 1, 'the scope survives');
        assert.equal(countIn(store, `SELECT last_seen AS n FROM tab WHERE id = '${SCOPE}'`), later, 'its last_seen was touched');
    } finally {
        store.close();
        rmSync(kept.dir, { recursive: true, force: true });
    }
});

test('both hosts blind, nothing grew, no view: the scope goes with its rows', () => {
    const then = Date.parse('2026-09-01T10:00:00Z');
    const later = then + (KEEP + 5) * DAY;
    const kept = adoptedLongAgo('e2e119-gone', then);
    const store = storeWithClock(kept.path, later);
    try {
        assert.ok(SCOPE_ROWS.slice(0, 2).every((table) => countIn(store, `SELECT count(*) AS n FROM ${table}`) > 0), 'the fixture holds scope rows');
        sweep(store, later);
        assert.equal(tabRows(store, SCOPE), 0);
        for (const table of SCOPE_ROWS) {
            assert.equal(countIn(store, `SELECT count(*) AS n FROM ${table}`), 0, `${table} is empty`);
        }
        assert.equal(tabRows(store, ORIGIN.tab), 0, 'the origin then follows keepDays');
    } finally {
        store.close();
        rmSync(kept.dir, { recursive: true, force: true });
    }
});

test('bytes nobody summarised, written before the cutoff, do not keep the scope', () => {
    const then = Date.parse('2026-09-01T10:00:00Z');
    const later = then + (KEEP + 5) * DAY;
    const kept = adoptedLongAgo('e2e119-stale', then);
    appendFileSync(kept.source, 'a last turn no run summarised');
    utimesSync(kept.source, new Date(then + DAY), new Date(then + DAY));
    const store = storeWithClock(kept.path, later);
    try {
        assert.ok(countIn(store, `SELECT max(cursor) AS n FROM transcript WHERE tab_id = '${SCOPE}'`) < BYTES.length + 1, 'the stored cursor is below the file size');
        sweep(store, later);
        sweep(store, later);
        assert.equal(tabRows(store, SCOPE), 0, 'the scope expires');
        for (const table of SCOPE_ROWS) {
            assert.equal(countIn(store, `SELECT count(*) AS n FROM ${table}`), 0, `${table} is empty`);
        }
    } finally {
        store.close();
        rmSync(kept.dir, { recursive: true, force: true });
    }
});

test('a legacy origin is protected while its scope lives', () => {
    const then = Date.parse('2026-09-01T10:00:00Z');
    const kept = adoptedLongAgo('e2e119-origin', then);
    const seen = then + (KEEP - 2) * DAY;
    const store = storeWithClock(kept.path, seen);
    try {
        store.scopes.enable();
        store.scopes.attach(tabId(ORIGIN.tab), [laneOfReader(ORIGIN, SESSION)]);
        sweep(store, then + (KEEP + 5) * DAY);
        assert.equal(tabRows(store, ORIGIN.tab), 1, 'the origin, older than keepDays, is kept while its scope is seen');
        assert.equal(tabRows(store, SCOPE), 1);
        sweep(store, seen + (KEEP + 1) * DAY);
        assert.equal(tabRows(store, SCOPE), 0, 'the scope expires');
        assert.equal(tabRows(store, ORIGIN.tab), 0, 'the origin goes on the same or the next sweep');
    } finally {
        store.close();
        rmSync(kept.dir, { recursive: true, force: true });
    }
});

test('the daemon\'s sweep protects a scope a view shows', () => {
    const then = Date.now() - (KEEP + 10) * DAY;
    const kept = adoptedLongAgo('e2e119-daemon', then);
    const store = storeWithClock(kept.path, Date.now());
    try {
        store.scopes.enable();
        store.scopes.attach(tabId(ORIGIN.tab), [laneOfReader(ORIGIN, SESSION)]);
        const lines: string[] = [];
        sweepWithSystemClock(store, (line) => { lines.push(textOf(line)); });
        assert.equal(tabRows(store, SCOPE), 1, lines.join('\n'));
        assert.equal(tabRows(store, ORIGIN.tab), 1, lines.join('\n'));
    } finally {
        store.close();
        rmSync(kept.dir, { recursive: true, force: true });
    }
});

function opened(store: Store): string[] {
    const seen: string[] = [];
    const exec = store.db.exec.bind(store.db);
    Object.assign(store.db, { exec: (query: string): void => { seen.push(query); exec(query); } });
    return seen;
}

const lastSeen = (store: Store, tab: string): number => countIn(store, `SELECT last_seen AS n FROM tab WHERE id = '${tab}'`);

test('the protection read writes nothing; the last_seen touch runs in one write transaction', () => {
    const then = Date.parse('2026-09-01T10:00:00Z');
    const later = then + (KEEP + 5) * DAY;
    const kept = adoptedLongAgo('e2e119-touch', then);
    appendFileSync(kept.source, 'more bytes the agent wrote');
    utimesSync(kept.source, new Date(later - DAY), new Date(later - DAY));
    const store = storeWithClock(kept.path, later);
    try {
        const before = lastSeen(store, SCOPE);
        const seen = opened(store);
        assert.ok(store.scopeRetention.protectedOf(instant(later), countOf(KEEP)).map(String).includes(SCOPE), 'the grown scope is protected');
        assert.equal(lastSeen(store, SCOPE), before, 'protectedOf leaves last_seen alone');
        assert.deepEqual(seen, [], 'protectedOf opens no transaction');
        assert.ok(store.scopeRetention.touchGrown(instant(later), countOf(KEEP)).map(String).includes(SCOPE));
        assert.equal(lastSeen(store, SCOPE), later, 'touchGrown moves last_seen');
        assert.deepEqual(seen, ['BEGIN IMMEDIATE', 'COMMIT']);
    } finally {
        store.close();
        rmSync(kept.dir, { recursive: true, force: true });
    }
});

test('holding and releasing a lane each write inside BEGIN IMMEDIATE', () => {
    const then = Date.parse('2026-09-01T10:00:00Z');
    const kept = adoptedLongAgo('e2e119-lane', then);
    let now = then + DAY;
    const store = storeOnClock(kept.path, () => now);
    const view = tabId(ORIGIN.tab);
    try {
        store.scopes.enable();
        store.scopes.attach(view, [laneOfReader(ORIGIN, SESSION)]);
        now += 120_000;
        const seen = opened(store);
        store.scopes.attach(view, [laneOfReader(ORIGIN, SESSION)]);
        assert.deepEqual(seen, ['BEGIN IMMEDIATE', 'COMMIT'], 'the held touch is one write transaction');
        assert.equal(countIn(store, `SELECT max(last_seen) AS n FROM scope_lane WHERE scope_id = '${SCOPE}'`), now);
        seen.length = 0;
        now += 1_000;
        store.scopes.attach(view, []);
        assert.deepEqual(seen, ['BEGIN IMMEDIATE', 'COMMIT'], 'the release is one write transaction');
        assert.equal(countIn(store, `SELECT count(*) AS n FROM scope_lane WHERE scope_id = '${SCOPE}' AND closed_at = ${now}`), 1);
    } finally {
        store.close();
        rmSync(kept.dir, { recursive: true, force: true });
    }
});
