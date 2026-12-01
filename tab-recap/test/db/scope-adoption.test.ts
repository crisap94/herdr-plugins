import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { brand, cursorOf, instant, sourcePathOf, textOf, type SessionCursor } from '@stateforge-labs/session-ledger';
import type { Store } from '#src/adapters/db/database.ts';
import { agentKind, paneId, tabId } from '#test/support/ids.ts';
import { add } from '#test/unify/prompt-world.ts';
import { dumpOf, missingRows } from '#test/unify/store-dump.ts';
import { ADOPT_START, PAIR, PAIR_SESSION, RETIRED, RETIRED_SESSION, SPLIT, SPLIT_ADOPTED, SPLIT_SESSION, countIn, laneOfReader, pairFixture, retiredFixture, scopeOfSession, sourceIn, splitFixture, storeWithClock } from '#test/unify/adoption-world.ts';
import { recordOps, scratchDir } from './support.ts';

const SOURCES = '/home/u/.claude/projects';
const VIEW = { tab: 'tbf0000000000000000000000000000099', pane: 't99' };
const SCOPED_TABLES = new Set(['tab', 'tab_host', 'chapter', 'run', 'task', 'run_task', 'run_task_lane', 'fact', 'transcript', 'adopted_fact', 'session_origin', 'origin_shadow', 'session_scope', 'scope_lane']);

function inStore(name: string, work: (store: Store, path: string, logs: string[]) => void): void {
    const dir = scratchDir(name);
    const logs: string[] = [];
    const path = join(dir, 'tab-recap.db');
    const store = storeWithClock(path, ADOPT_START + 7_200_000, (line) => { logs.push(line); });
    try {
        work(store, path, logs);
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
}

const follow = (store: Store, view: { readonly tab: string; readonly pane: string }, session: string): void => {
    store.scopes.attach(tabId(view.tab), [laneOfReader(view, session)]);
};

const adoptedTexts = (store: Store, scope: string): readonly string[] =>
    store.db.prepare('SELECT f.text AS text FROM adopted_fact a JOIN fact f ON f.id = a.to_fact WHERE a.scope_id = ? ORDER BY f.text').all(scope).map((row) => String(row['text']));

test('each byte span counts once', () => {
    inStore('adopt-span', (store) => {
        splitFixture(store, sourceIn(SOURCES, SPLIT_SESSION));
        store.scopes.enable();
        follow(store, VIEW, SPLIT_SESSION);
        const scope = scopeOfSession(SPLIT_SESSION);
        const texts = adoptedTexts(store, scope);
        assert.equal(texts.length, SPLIT_ADOPTED);
        assert.equal(countIn(store, `SELECT count(DISTINCT from_fact) AS n FROM adopted_fact WHERE scope_id = '${scope}'`), SPLIT_ADOPTED, 'no two adopted facts share an origin fact');
        assert.ok(!texts.some((text) => text.startsWith(`${SPLIT.w29.tab} minute 30`)), 'a shadowed fact is not adopted');
        assert.ok(!texts.some((text) => text.startsWith(SPLIT.w2A.tab)), 'a retired tab gives nothing');
        assert.equal(countIn(store, `SELECT count(*) AS n FROM fact WHERE tab_id = '${scope}'`), SPLIT_ADOPTED);
    });
});

test('adoption respects retirement', () => {
    inStore('adopt-retired', (store) => {
        retiredFixture(store, sourceIn(SOURCES, RETIRED_SESSION));
        store.scopes.enable();
        follow(store, RETIRED.desk, RETIRED_SESSION);
        const texts = adoptedTexts(store, scopeOfSession(RETIRED_SESSION));
        assert.equal(texts.filter((text) => text.startsWith(RETIRED.tui.tab)).length, 0, 'nothing behind the empty retirement chapter');
        assert.equal(texts.filter((text) => text.startsWith(RETIRED.desk.tab)).length, 18);
    });
});

test('old rows are unchanged', () => {
    inStore('adopt-rows', (store, path) => {
        splitFixture(store, sourceIn(SOURCES, SPLIT_SESSION));
        pairFixture(store, sourceIn(SOURCES, PAIR_SESSION));
        store.checkpoint();
        const before = dumpOf(path);
        store.scopes.enable();
        follow(store, SPLIT.w29, SPLIT_SESSION);
        follow(store, PAIR.desk, PAIR_SESSION);
        store.checkpoint();
        const after = dumpOf(path);
        for (const table of Object.keys(before.tables)) {
            assert.deepEqual(missingRows(before, after, table), [], `${table} keeps every row as it was`);
        }
        const added = Object.keys(after.tables).filter((table) => (after.tables[table]?.length ?? 0) > (before.tables[table]?.length ?? 0));
        assert.deepEqual(added.filter((table) => !SCOPED_TABLES.has(table)), [], 'new rows only in the scope tables and the scope\'s own rows');
        for (const table of ['tab', 'chapter', 'task', 'fact', 'transcript']) {
            const fresh = (after.tables[table] ?? []).filter((row) => !(before.tables[table] ?? []).includes(row));
            assert.ok(fresh.every((row) => row.includes('"ss:claude:')), `every new ${table} row is the scope's`);
        }
    });
});

test('adoption happens once', () => {
    inStore('adopt-once', (store) => {
        splitFixture(store, sourceIn(SOURCES, SPLIT_SESSION));
        store.scopes.enable();
        follow(store, VIEW, SPLIT_SESSION);
        store.scopes.attach(tabId(VIEW.tab), []);
        follow(store, VIEW, SPLIT_SESSION);
        follow(store, SPLIT.w29, SPLIT_SESSION);
        const scope = scopeOfSession(SPLIT_SESSION);
        assert.equal(countIn(store, `SELECT count(*) AS n FROM run JOIN chapter ON chapter.id = run.chapter_id WHERE chapter.tab_id = '${scope}' AND run.cause = 'imported'`), 1);
        assert.equal(countIn(store, 'SELECT count(*) AS n FROM session_scope'), 1);
        assert.equal(countIn(store, `SELECT count(*) AS n FROM fact WHERE tab_id = '${scope}'`), SPLIT_ADOPTED);
    });
});

test('a failure mid-copy leaves nothing', () => {
    inStore('adopt-fails', (store, _path, logs) => {
        splitFixture(store, sourceIn(SOURCES, SPLIT_SESSION));
        store.db.exec("CREATE TRIGGER refuse_scope_fact BEFORE INSERT ON fact WHEN NEW.tab_id LIKE 'ss:%' BEGIN SELECT RAISE(ABORT, 'constraint failed'); END");
        store.scopes.enable();
        const attached = store.scopes.attach(tabId(VIEW.tab), [laneOfReader(VIEW, SPLIT_SESSION)]);
        assert.equal(attached.attached.length, 1, 'the follow proceeds');
        assert.ok(logs.some((line) => line.includes('could not adopt')), logs.join('\n'));
        for (const table of ['tab', 'chapter', 'task', 'transcript', 'fact']) {
            assert.equal(countIn(store, `SELECT count(*) AS n FROM ${table} WHERE ${table === 'tab' ? 'id' : 'tab_id'} LIKE 'ss:%'`), 0, `${table} holds nothing of the attempt`);
        }
        for (const table of ['session_scope', 'session_origin', 'origin_shadow', 'adopted_fact', 'run']) {
            const where = table === 'run' ? " WHERE cause = 'imported'" : '';
            assert.equal(countIn(store, `SELECT count(*) AS n FROM ${table}${where}`), 0, `${table} holds nothing of the attempt`);
        }
    });
});

test('the imported run is free and dated at the latest origin run', () => {
    inStore('adopt-run', (store) => {
        splitFixture(store, sourceIn(SOURCES, SPLIT_SESSION));
        store.scopes.enable();
        follow(store, VIEW, SPLIT_SESSION);
        const runs = store.db.prepare('SELECT r.at AS at, r.cause AS cause, r.cost_micro_usd AS cost, r.backend AS backend, r.language AS language, r.error AS error FROM run r JOIN chapter c ON c.id = r.chapter_id WHERE c.tab_id = ?').all(scopeOfSession(SPLIT_SESSION));
        assert.deepEqual(runs, [{ at: ADOPT_START + 60 * 60_000, cause: 'imported', cost: 0, backend: 'claude', language: 'en', error: null }], 'the latest origin last good run is w2C:t1\'s, at minute 60');
    });
});

const OTHER_SESSION = '07e4a111-1111-2222-3333-444455556666';
const MIXED = 'w61:t1';
const EARLY = ADOPT_START - 5 * 3_600_000;

const seat = (session: string, pane: string, at: number): SessionCursor => ({ key: paneId(pane), agent: agentKind('claude'), transcript: sourcePathOf(sourceIn(SOURCES, session)), cursor: cursorOf(at), tail: null, title: null, lastPrompt: null, harnessRecap: null });

const facts = { cause: 'turn-ended', backend: textOf('claude'), language: textOf('en'), costUsd: brand<number, 'Usd'>(0), error: null } as const;

function mixedOrigin(store: Store): void {
    const scope = tabId(MIXED);
    store.records.advance({ scope, at: instant(EARLY), error: null, sessions: [seat(OTHER_SESSION, 'w61:p2', 0)] });
    recordOps(store, { ...facts, scope, at: instant(EARLY + 600_000), sessions: [seat(OTHER_SESSION, 'w61:p2', 100)],
        tasks: [{ id: textOf('t1'), name: textOf('work'), sessions: [paneId('w61:p2')] }], ops: [{ task: textOf('t1'), ops: [add('next', 'born on the other session')] }] });
    store.records.advance({ scope, at: instant(EARLY + 1_100_000), error: null, sessions: [seat(SPLIT_SESSION, 'w61:p1', 0)] });
    recordOps(store, { ...facts, scope, at: instant(EARLY + 1_200_000), sessions: [seat(SPLIT_SESSION, 'w61:p1', 100), seat(OTHER_SESSION, 'w61:p2', 100)],
        tasks: [{ id: textOf('t1'), name: textOf('work'), sessions: [paneId('w61:p1')] }, { id: textOf('t2'), name: textOf('other'), sessions: [paneId('w61:p2')] }],
        ops: [{ task: textOf('t1'), ops: [add('next', 'open on this session'), add('next', 'closed long ago')] }, { task: textOf('t2'), ops: [add('next', 'a task of the other session')] }] });
    store.db.prepare("UPDATE fact SET state = 'closed', closed_why = 'done', closed_at = ? WHERE text = 'closed long ago'").run(ADOPT_START + 7_200_000 - 3 * 3_600_000);
}

test('adoption takes only the session\'s tasks, facts born on it and recently closed ones', () => {
    inStore('adopt-select', (store) => {
        mixedOrigin(store);
        store.scopes.enable();
        follow(store, VIEW, SPLIT_SESSION);
        assert.deepEqual(adoptedTexts(store, scopeOfSession(SPLIT_SESSION)), ['open on this session']);
    });
});
