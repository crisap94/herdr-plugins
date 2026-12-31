import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Database } from 'bun:sqlite';
import { toolName } from '@stateforge-labs/herdr-sdk/pane-tokens';
import { SESSION_STATUSES, SKIP_GATES, instant, must, textOf, usdOf } from '@stateforge-labs/session-ledger';
import { backupPath, backupsOf } from '@stateforge-labs/session-ledger-sqlite/unstable/backup.ts';
import { IN_MEMORY, closeDatabase } from '@stateforge-labs/session-ledger-sqlite/unstable/connection.ts';
import { latestVersion, migrate, versionOf } from '@stateforge-labs/session-ledger-sqlite/unstable/migrate.ts';
import { storeOver } from '#src/adapters/db/database.ts';
import { openDatabase } from '#src/adapters/db/open.ts';
import { MIGRATIONS } from '#src/adapters/db/schema/index.ts';
import { ids } from '#src/adapters/db/uuid7.ts';
import { COMPACT_EXCHANGE } from '#src/recap/domain/compact-request.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { paneIdOf, parseSessionId } from '#src/recap/domain/ids.ts';
import { paneId, tabId } from '#test/support/ids.ts';
import { requestRows } from '#test/support/request-rows.ts';
import { viewRecord } from '#test/support/tab-view-records.ts';
import { TERMINAL_LANE, claimAsTerminal, storeAt, terminalFixture } from '#test/unify/prompt-world.ts';
import { dumpOf, sameRows } from '#test/unify/store-dump.ts';
import { rid } from '../fakes/ask-ledger.ts';
import { cursor, memoryStore, must as mustPresent, newId, openFixture, recordOps, scratchDir, shapeOf } from './support.ts';

const SCHEMA_V1_FIXTURE = join(import.meta.dirname, 'fixtures', 'schema-v1.sql');

const shape = (db: Database): string[] =>
    (db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name").all() as { type: string; name: string; tbl_name: string; sql: string }[])
        .map((row) => `${row.type} ${row.name} ${row.tbl_name} ${row.sql.replaceAll(/\s+/g, ' ').replaceAll('"', '').replaceAll(/\s*\(\s*/g, '(').replaceAll(/\s*\)\s*/g, ')').replaceAll(/\s*,\s*/g, ',').trim()}`);

const shapeNoAlter = (db: Database): string[] =>
    (db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name").all() as { type: string; name: string; tbl_name: string; sql: string }[])
        .map((row) => `${row.type} ${row.name} ${row.tbl_name} ${row.sql.replaceAll(/\s+/g, ' ').replace(/ALTER|"/g, '').replaceAll(/\s*\(\s*/g, '(').replaceAll(/\s*\)\s*/g, ')').replaceAll(/\s*,\s*/g, ',').trim()}`);

const shapeNoTblName = (db: Database): string[] =>
    (db.prepare("SELECT type, name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name").all() as { type: string; name: string; sql: string }[])
        .map((row) => `${row.type} ${row.name} ${row.sql.replaceAll(/\s+/g, ' ').replace(/ALTER|"/g, '').replaceAll(/\s*[(),]\s*/g, (match) => match.trim()).trim()}`);

const freshDb = (): Database => {
    const opened = openDatabase(fsPathOf(IN_MEMORY));
    if (opened.kind !== 'ready') {
        throw new Error('a fresh in-memory database is never newer');
    }
    return opened.db;
};

const hexId = (n: number): string => `x'${n.toString(16).padStart(32, '0')}'`;
const plainRows = (db: Database, sql: string): object[] => db.prepare(sql).all().map((row) => Object.assign({}, row));
const rejectsConstraint = (action: () => void): void => {
    assert.throws(action, /CHECK constraint failed|FOREIGN KEY constraint failed|UNIQUE constraint failed/);
};
const countOf = (db: Database, table: string): number => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

const unfinishedCompactionAsks = (db: Database): readonly unknown[] =>
    db.prepare("SELECT pane, answer FROM compaction WHERE origin = 'request' AND answer IS NOT NULL AND finished_at IS NULL").all().map((row) => ({ pane: row['pane'], answer: row['answer'] }));

const insertRequest = (db: Database, row: { kind: string; target?: string; hidden?: string | null; pane?: string | null; to_pane?: string | null; refresh_first?: number; note?: string | null; answer?: string | null }): void => {
    db.prepare('INSERT INTO request (id, at, kind, target, hidden, pane, note, origin, answer, to_pane, refresh_first) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(ids.next(), 1, row.kind, row.target ?? 'w1:t1', row.hidden ?? null, row.pane ?? null, row.note ?? null, 'operator', row.answer ?? null, row.to_pane ?? null, row.refresh_first ?? 0);
};

const seedTab = (db: Database, id: string): void => {
    db.prepare('INSERT INTO tab (id, first_seen, last_seen) VALUES (?, 1, 1)').run(id);
};

const seedTask = (db: Database, key: string): Uint8Array => {
    const id = ids.next();
    db.prepare("INSERT INTO task (id, tab_id, key) VALUES (?, 'w1:t1', ?)").run(id, key);
    return id;
};

const insertClosed = (db: Database, row: { readonly pane?: string; readonly closedAt?: number; readonly task?: Uint8Array | null; readonly name?: string | null }): void => {
    db.prepare('INSERT INTO closed_lane (tab_id, pane, closed_at, agent, cwd, task_id, task_name) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run('w1:t1', row.pane ?? 'w1:p1', row.closedAt ?? 1, 'claude', null, row.task ?? null, row.name ?? null);
};

const insertHandoff = (db: Database, closedAt: number | null): void => {
    db.prepare("INSERT INTO request (id, at, kind, target, pane, to_pane, closed_at) VALUES (?, 1, 'handoff', 'w1:t1', 'w1:p1', 'w1:p2', ?)").run(ids.next(), closedAt);
};

const v20Store = (root: string): string => {
    const path = join(root, 'tab-recap.db');
    const opened = openDatabase(fsPathOf(path), MIGRATIONS.slice(0, 20));
    assert.equal(opened.kind, 'ready');
    const store = storeOver(opened.db);
    recordOps(store, { scope: tabId('w1:t1'), at: instant(1000), cause: 'requested', backend: textOf('fake'), language: textOf('en'), costUsd: usdOf(0), error: null, sessions: [cursor('w1:p1')], tasks: [{ id: textOf('t1'), name: textOf('Login'), sessions: [paneIdOf('w1:p1')] }], ops: [] });
    store.views.writeTab(viewRecord({ tab: 'w1:t1', column: 'w1:p9', at: 1000, lanes: [{ pane: 'w1:p1', agent: 'claude', status: 'idle', title: 'login', cwd: '/repo' }] }));
    store.views.writeTab(viewRecord({ tab: 'tb00000000000000000000000001', column: null, at: 2000, lanes: [{ pane: 't19', agent: 'claude', status: 'working', title: 'desk', cwd: '/desk' }] }));
    store.close();
    return path;
};

describe('migration 4 (compaction table)', () => {
    test('migration 4 from a v3 database with data: backup tab-recap.db.v3.bak, rows kept, the table and its readable view exist', () => {
        const dir = scratchDir('v3');
        try {
            const path = join(dir, 'tab-recap.db');
            const old = openFixture(path);
            old.exec('PRAGMA journal_mode = WAL');
            migrate(old, MIGRATIONS.slice(0, 3));
            old.exec("INSERT INTO tab (id, first_seen, last_seen) VALUES ('w1:t1', 1, 1)");
            old.exec("INSERT INTO request (id, at, kind, target) VALUES (x'01880000000070008000000000000001', 5, 'refresh', 'w1:t1')");
            assert.equal(versionOf(old), 3);
            old.close();
            const opened = openDatabase(fsPathOf(path));
            assert.equal(opened.kind, 'ready');
            assert.equal(versionOf(opened.db), MIGRATIONS.length);
            assert.deepEqual(backupsOf(path).map((file) => file.slice(path.length)), ['.v3.bak']);
            assert.equal(versionOf(openFixture(`${path}.v3.bak`)), 3);
            assert.deepEqual({ ...(opened.db.prepare('SELECT target FROM request').get() as object) }, { target: 'w1:t1' });
            opened.db.prepare("INSERT INTO compaction (id, tab_id, pane, agent, stage, started_at, stage_at) VALUES (?, 'w1:t1', 'p', 'claude', 'compacting', 1, 1)").run(newId());
            const view = opened.db.prepare('SELECT id, stage FROM compaction_readable').get() as { id: string; stage: string };
            assert.match(view.id, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/);
            assert.deepEqual(opened.db.prepare('PRAGMA foreign_key_check').all(), []);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    test('the CHECKs refuse an unknown stage, a finished stage without finished_at, a running one with it, and a template reason without a brief', () => {
        const made = memoryStore();
        made.db.prepare("INSERT INTO tab (id, first_seen, last_seen) VALUES ('w1:t1', 1, 1), ('w1:t2', 1, 1)").run();
        const { db } = made;
        const row = (stage: string, finished: number | null, brief: string | null = null, why: string | null = null): void => {
            db.prepare('INSERT INTO compaction (id, tab_id, pane, agent, stage, brief, template_why, started_at, stage_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, ?)').run(newId(), 'w1:t1', 'p', 'claude', stage, brief, why, finished);
        };
        assert.throws(() => { row('thinking', null); }, /CHECK/);
        assert.throws(() => { row('compacted', null); }, /CHECK/);
        assert.throws(() => { row('compacting', 5); }, /CHECK/);
        assert.throws(() => { row('compacted', 5, null, 'why'); }, /CHECK/);
        assert.throws(() => { row('compacted', 5, 'dictated'); }, /CHECK/);
        row('compacted', 5, 'template', 'the answer was empty');
        row('skipped', 5);
        assert.throws(() => { db.prepare("UPDATE compaction SET tokens_after = -1 WHERE stage = 'skipped'").run(); }, /CHECK/);
    });
});

describe('migration 7 (story and curate request)', () => {
    test('migration 7 from the oldest fixture: every registered migration runs, a fresh install is the same schema, requests and tasks survive', () => {
        const dir = scratchDir('m7');
        try {
            const old = openFixture(join(dir, 'old.db'));
            old.exec(readFileSync(SCHEMA_V1_FIXTURE, 'utf8'));
            assert.equal(versionOf(old), 1);
            migrate(old, MIGRATIONS.slice(0, 7));
            assert.equal(versionOf(old), 7);
            const fresh = openDatabase(fsPathOf(IN_MEMORY), MIGRATIONS.slice(0, 7));
            assert.equal(fresh.kind, 'ready');
            assert.deepEqual(shapeNoTblName(old), shapeNoTblName(fresh.db));
            assert.deepEqual(old.prepare('PRAGMA foreign_key_check').all(), []);
            assert.deepEqual(old.prepare("SELECT name FROM pragma_table_info('task') WHERE name LIKE 'story_%' ORDER BY name").all().map((row) => Object.assign({}, row)), [{ name: 'story_at' }, { name: 'story_text' }]);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    test('migration 7: the request CHECK accepts curate (a tab only) and still refuses an unknown kind and a stray pane or note', () => {
        const { db } = memoryStore();
        const insert = (kind: string, pane: string | null = null): void => {
            db.prepare('INSERT INTO request (id, at, kind, target, pane) VALUES (?, 1, ?, ?, ?)').run(ids.next(), kind, 'w1:t1', pane);
        };
        insert('curate');
        assert.throws(() => { insert('curate', 'w1:p1'); }, /CHECK/);
        assert.throws(() => { insert('other'); }, /CHECK/);
        assert.equal(mustPresent(db.prepare("SELECT count(*) AS n FROM request_readable WHERE kind = 'curate'").get() as { n: number }).n, 1);
    });

    test('upgrading a database of version 6 backs it up as .v6.bak first', () => {
        const dir = scratchDir('m7bak');
        try {
            const path = join(dir, 'tab-recap.db');
            const six = openDatabase(fsPathOf(path), MIGRATIONS.slice(0, 6));
            assert.equal(six.kind, 'ready');
            six.db.close();
            const seven = openDatabase(fsPathOf(path), MIGRATIONS.slice(0, 7));
            assert.equal(seven.kind, 'ready');
            assert.ok(existsSync(backupPath(path, 6)));
            assert.equal(versionOf(seven.db), 7);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('migrations 9 to 19 (schema evolution and data survival)', () => {
    test('migration 9 from a v8 database with facts in it: they keep every column, gain a nullable anchor, the readable view shows it; the backup is v8', () => {
        const dir = scratchDir('v8');
        try {
            const path = join(dir, 'tab-recap.db');
            const old = openDatabase(fsPathOf(path), MIGRATIONS.slice(0, 8));
            assert.equal(old.kind, 'ready');
            old.db.exec("INSERT INTO tab (id, first_seen, last_seen) VALUES ('w1:t1', 1, 2)");
            old.db.exec("INSERT INTO chapter (id, tab_id, n, started_at) VALUES (x'00000000000000000000000000000001', 'w1:t1', 1, 1)");
            old.db.exec("INSERT INTO run (id, chapter_id, at, cause, language) VALUES (x'00000000000000000000000000000002', x'00000000000000000000000000000001', 5, 'requested', 'en')");
            old.db.exec("INSERT INTO task (id, tab_id, key) VALUES (x'00000000000000000000000000000003', 'w1:t1', 't1')");
            old.db.exec("INSERT INTO fact (id, tab_id, task_id, section, text, first_at, last_at, state, born_run, last_run, language) VALUES (x'00000000000000000000000000000004', 'w1:t1', x'00000000000000000000000000000003', 'done', 'Merged !256.', 5, 5, 'open', x'00000000000000000000000000000002', x'00000000000000000000000000000002', 'en')");
            old.db.close();
            const opened = openDatabase(fsPathOf(path));
            assert.equal(opened.kind, 'ready');
            assert.equal(versionOf(opened.db), MIGRATIONS.length);
            assert.deepEqual(backupsOf(path).map((name) => name.slice(-7)), ['.v8.bak']);
            assert.deepEqual(plainRows(opened.db, 'SELECT text, anchor FROM fact'), [{ text: 'Merged !256.', anchor: null }]);
            assert.deepEqual(plainRows(opened.db, 'SELECT text, anchor FROM fact_readable'), [{ text: 'Merged !256.', anchor: null }]);
            opened.db.exec("UPDATE fact SET anchor = 'the pipeline went green'");
            assert.throws(() => { opened.db.exec("UPDATE fact SET anchor = ''"); }, /CHECK/);
            assert.deepEqual(shapeNoAlter(opened.db), shapeNoAlter(freshDb()), 'upgraded == fresh');
            assert.deepEqual(opened.db.prepare('PRAGMA foreign_key_check').all(), []);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    test('migration 10 from a v9 database: manual boundaries read as plugin, links and chapters survive, a compaction is an operator one, and a decision can be written; the backup is v9', () => {
        const dir = scratchDir('v9');
        try {
            const path = join(dir, 'tab-recap.db');
            const old = openDatabase(fsPathOf(path), MIGRATIONS.slice(0, 9));
            assert.equal(old.kind, 'ready');
            old.db.exec("INSERT INTO tab (id, first_seen, last_seen) VALUES ('w1:t1', 1, 2)");
            old.db.exec(`INSERT INTO chapter (id, tab_id, n, started_at) VALUES (${hexId(1)}, 'w1:t1', 1, 1), (${hexId(2)}, 'w1:t1', 2, 50)`);
            old.db.exec(`INSERT INTO transcript (id, tab_id, pane, agent, source, attached, position, cursor, first_seen) VALUES (${hexId(3)}, 'w1:t1', 'w1:p1', 'claude', '/x.jsonl', 1, 0, 0, 1)`);
            old.db.exec(`INSERT INTO boundary (id, chapter_id, transcript_id, kind, at, trigger, cursor, tokens_before, tokens_after, took_ms) VALUES
                (${hexId(4)}, ${hexId(2)}, ${hexId(3)}, 'compacted', 50, 'manual', 9, 800, 14, 15), (${hexId(5)}, ${hexId(2)}, ${hexId(3)}, 'compacted', 60, 'auto', 10, NULL, NULL, NULL), (${hexId(6)}, ${hexId(2)}, ${hexId(3)}, 'switched', 70, NULL, 11, NULL, NULL, NULL)`);
            old.db.exec(`INSERT INTO compaction (id, tab_id, pane, agent, stage, brief, started_at, stage_at, finished_at, boundary_id) VALUES (${hexId(7)}, 'w1:t1', 'w1:p1', 'claude', 'compacted', 'written', 49, 50, 50, ${hexId(4)})`);
            old.db.close();
            const opened = openDatabase(fsPathOf(path));
            assert.equal(opened.kind, 'ready');
            const { db } = opened;
            assert.equal(versionOf(db), MIGRATIONS.length);
            assert.deepEqual(backupsOf(path).map((name) => name.slice(-7)), ['.v9.bak']);
            assert.deepEqual(plainRows(db, 'SELECT kind, at, trigger, cursor, tokens_before, tokens_after, took_ms FROM boundary ORDER BY at'), [
                { kind: 'compacted', at: instant(50), trigger: 'plugin', cursor: 9, tokens_before: 800, tokens_after: 14, took_ms: 15 },
                { kind: 'compacted', at: instant(60), trigger: 'auto', cursor: 10, tokens_before: null, tokens_after: null, took_ms: null },
                { kind: 'switched', at: 70, trigger: null, cursor: 11, tokens_before: null, tokens_after: null, took_ms: null },
            ]);
            assert.deepEqual(plainRows(db, 'SELECT trigger FROM boundary_readable WHERE at = 50'), [{ trigger: 'plugin' }]);
            assert.deepEqual(plainRows(db, 'SELECT n, cause FROM chapter_span ORDER BY n'), [{ n: 1, cause: 'start' }, { n: 2, cause: 'compacted,compacted,switched' }]);
            assert.deepEqual(plainRows(db, 'SELECT origin, boundary_id = (SELECT id FROM boundary WHERE at = 50) AS linked FROM compaction'), [{ origin: 'operator', linked: 1 }]);
            assert.throws(() => { db.exec("UPDATE boundary SET trigger = 'robot' WHERE at = 60"); }, /CHECK/);
            assert.throws(() => { db.exec("UPDATE compaction SET origin = 'robot'"); }, /CHECK/);
            db.exec("UPDATE boundary SET trigger = 'manual' WHERE at = 60");
            db.exec("UPDATE compaction SET origin = 'auto'");
            db.exec(`INSERT INTO autocompact_decision (id, tab_id, pane, agent, at, mode, share, tokens, window, gate, verdict, answers, compaction_id) VALUES (${hexId(8)}, 'w1:t1', 'w1:p1', 'claude', 55, 'on', 61, 610000, 1000000, 'ask', 'compact', '{"closes_request":0.9}', ${hexId(7)})`);
            assert.deepEqual(plainRows(db, 'SELECT verdict, cost_micro_usd, compaction_id FROM autocompact_decision_readable').map((row) => Object.keys(row)), [['verdict', 'cost_micro_usd', 'compaction_id']]);
            assert.throws(() => { db.exec("UPDATE autocompact_decision SET verdict = 'maybe'"); }, /CHECK/);
            assert.throws(() => { db.exec("UPDATE autocompact_decision SET gate = 'vibes'"); }, /CHECK/);
            db.exec(`DELETE FROM compaction WHERE id = ${hexId(7)}`);
            assert.deepEqual(plainRows(db, 'SELECT compaction_id FROM autocompact_decision'), [{ compaction_id: null }], 'a deleted compaction leaves the decision');
            db.exec("DELETE FROM tab WHERE id = 'w1:t1'");
            assert.deepEqual(plainRows(db, 'SELECT * FROM autocompact_decision'), [], 'a forgotten tab takes its decisions');
            assert.deepEqual(shape(db), shape(freshDb()), 'upgraded == fresh');
            assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    test('migration 11 from a v10 database: one skip per lane (replaced, not appended), readable without blobs, and a forgotten tab takes its skips; upgraded == fresh', () => {
        const dir = scratchDir('v10');
        try {
            const path = join(dir, 'tab-recap.db');
            const old = openDatabase(fsPathOf(path), MIGRATIONS.slice(0, 10));
            assert.equal(old.kind, 'ready');
            old.db.exec("INSERT INTO tab (id, first_seen, last_seen) VALUES ('w1:t1', 1, 2)");
            old.db.close();
            const opened = openDatabase(fsPathOf(path));
            assert.equal(opened.kind, 'ready');
            const { db } = opened;
            assert.equal(versionOf(db), MIGRATIONS.length);
            db.exec("INSERT INTO autocompact_skip (tab_id, pane, agent, at, gate, share, detail) VALUES ('w1:t1', 'w1:p1', 'claude', 10, 'busy', 62, 'this lane')");
            db.exec("INSERT INTO autocompact_skip (tab_id, pane, agent, at, gate, share, detail) VALUES ('w1:t1', 'w1:p1', 'claude', 20, 'cooldown', NULL, NULL) ON CONFLICT (tab_id, pane) DO UPDATE SET at = excluded.at, gate = excluded.gate, share = excluded.share, detail = excluded.detail");
            assert.deepEqual(plainRows(db, 'SELECT at, gate, share, detail FROM autocompact_skip_readable'), [{ at: 20, gate: 'cooldown', share: null, detail: null }]);
            assert.throws(() => { db.exec("INSERT INTO autocompact_skip (tab_id, pane, agent, at, gate) VALUES ('w1:t1', 'w1:p2', 'claude', 1, 'vibes')"); }, /CHECK/);
            assert.throws(() => { db.exec("INSERT INTO autocompact_skip (tab_id, pane, agent, at, gate, share) VALUES ('w1:t1', 'w1:p3', 'claude', 1, 'busy', -1)"); }, /CHECK/);
            db.exec("DELETE FROM tab WHERE id = 'w1:t1'");
            assert.equal(countOf(db, 'autocompact_skip'), 0, 'a forgotten tab takes its skips');
            assert.deepEqual(shape(db), shape(freshDb()), 'upgraded == fresh');
            assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    test('migration 12 from a v11 database: old rows kept, origin request and an answer id accepted, other words refused; upgraded == fresh', () => {
        const dir = scratchDir('v11');
        try {
            const path = join(dir, 'tab-recap.db');
            const old = openDatabase(fsPathOf(path), MIGRATIONS.slice(0, 11));
            assert.equal(old.kind, 'ready');
            old.db.exec("INSERT INTO tab (id, first_seen, last_seen) VALUES ('w1:t1', 1, 2)");
            old.db.exec("INSERT INTO compaction (id, tab_id, pane, agent, stage, started_at, stage_at, finished_at, origin) VALUES (X'00000000000000000000000000000001', 'w1:t1', 'w1:p1', 'claude', 'compacted', 1, 2, 2, 'auto')");
            old.db.exec("INSERT INTO request (id, at, kind, target, pane, note, origin) VALUES (X'00000000000000000000000000000002', 3, 'compact', 'w1:t1', 'w1:p1', NULL, 'operator')");
            old.db.close();
            const opened = openDatabase(fsPathOf(path));
            assert.equal(opened.kind, 'ready');
            const { db } = opened;
            assert.equal(versionOf(db), MIGRATIONS.length);
            assert.deepEqual(plainRows(db, 'SELECT stage, origin FROM compaction_readable'), [{ stage: 'compacted', origin: 'auto' }]);
            assert.deepEqual(plainRows(db, 'SELECT kind, origin FROM request_readable'), [{ kind: 'compact', origin: 'operator' }]);
            db.exec("INSERT INTO compaction (id, tab_id, pane, agent, stage, started_at, stage_at, finished_at, origin) VALUES (X'00000000000000000000000000000003', 'w1:t1', 'w1:p1', 'claude', 'skipped', 4, 4, 4, 'request')");
            db.exec("INSERT INTO request (id, at, kind, target, pane, note, origin, answer) VALUES (X'00000000000000000000000000000004', 5, 'compact', 'w1:t1', 'w1:p1', NULL, 'request', 'r7')");
            assert.equal((db.prepare("SELECT answer FROM request WHERE origin = 'request'").get() as { answer: string }).answer, 'r7');
            assert.throws(() => { db.exec("INSERT INTO request (id, at, kind, target, origin) VALUES (X'00000000000000000000000000000005', 6, 'refresh', 'w1:t1', 'vibes')"); }, /CHECK/);
            assert.throws(() => { db.exec("INSERT INTO request (id, at, kind, target, answer) VALUES (X'00000000000000000000000000000006', 6, 'refresh', 'w1:t1', 'r7')"); }, /CHECK/, 'an answer belongs to a compaction request only');
            assert.throws(() => { db.exec("INSERT INTO compaction (id, tab_id, pane, agent, stage, started_at, stage_at, finished_at, origin) VALUES (X'00000000000000000000000000000007', 'w1:t1', 'w1:p1', 'claude', 'skipped', 4, 4, 4, 'vibes')"); }, /CHECK/);
            assert.deepEqual(shape(db), shape(freshDb()), 'upgraded == fresh');
            assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    test('migration 13 from a v12 database: an answer id on a compaction, asks remembered by (tool, id), an unfinished ask and a queued one read back; upgraded == fresh', () => {
        const dir = scratchDir('v12');
        try {
            const path = join(dir, 'tab-recap.db');
            const old = openDatabase(fsPathOf(path), MIGRATIONS.slice(0, 12));
            assert.equal(old.kind, 'ready');
            old.db.exec("INSERT INTO tab (id, first_seen, last_seen) VALUES ('w1:t1', 1, 2)");
            old.db.exec("INSERT INTO compaction (id, tab_id, pane, agent, stage, started_at, stage_at, origin) VALUES (X'00000000000000000000000000000001', 'w1:t1', 'w1:p1', 'claude', 'compacting', 1, 2, 'request')");
            old.db.close();
            const opened = openDatabase(fsPathOf(path));
            assert.equal(opened.kind, 'ready');
            const { db } = opened;
            assert.equal(versionOf(db), MIGRATIONS.length);
            db.exec("UPDATE compaction SET answer = 'r7' WHERE origin = 'request'");
            assert.throws(() => { db.exec("UPDATE compaction SET answer = 'this id is far too long to fit' WHERE origin = 'request'"); }, /CHECK/);
            const store = storeOver(db);
            assert.deepEqual(unfinishedCompactionAsks(db), [{ pane: 'w1:p1', answer: 'r7' }]);
            store.compactions.interrupted(instant(3), textOf('restarted'));
            assert.deepEqual(unfinishedCompactionAsks(db), [], 'once interrupted, nothing is unfinished');
            const coordinator = must(toolName('coordinator'));
            const ask = { exchange: COMPACT_EXCHANGE, requester: coordinator, id: rid('r7'), pane: paneId('w1:p1'), at: instant(3), ref: null };
            assert.equal(store.asks.seen(COMPACT_EXCHANGE, coordinator, rid('r7')), 'unseen');
            store.asks.record(ask);
            assert.equal(store.asks.seen(COMPACT_EXCHANGE, coordinator, rid('r7')), 'seen');
            assert.equal(store.asks.seen(COMPACT_EXCHANGE, must(toolName('other')), rid('r7')), 'unseen', 'the same id from another tool is another request');
            store.asks.record(ask);
            store.requests.requestCompact({ tab: tabId('w1:t1'), pane: paneId('w1:p2'), note: null, origin: 'request', answer: textOf('r8') });
            assert.deepEqual(requestRows(store).answered(), [{ pane: 'w1:p2', answer: 'r8' }]);
            assert.deepEqual(requestRows(store).answered(), []);
            assert.deepEqual(shapeOf(db), shapeOf(freshDb()), 'upgraded == fresh');
            assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    test('migration 14 upgrades a real v13 store with rows and keeps both readable views usable', () => {
        const old = openDatabase(fsPathOf(IN_MEMORY), MIGRATIONS.slice(0, 13));
        assert.equal(old.kind, 'ready');
        old.db.exec("INSERT INTO tab (id, first_seen, last_seen) VALUES ('w1:t1', 1, 2)");
        old.db.exec("INSERT INTO autocompact_decision (id, tab_id, pane, agent, at, mode, share, tokens, window, gate, verdict, answers) VALUES (X'00000000000000000000000000000001', 'w1:t1', 'w1:p1', 'claude', 1, 'shadow', 60, 600000, 1000000, 'ask', 'compact', '{}')");
        old.db.exec("INSERT INTO autocompact_skip (tab_id, pane, agent, at, gate, share, detail) VALUES ('w1:t1', 'w1:p2', 'claude', 2, 'in-flight', 60, 'running')");
        const { db } = old;
        migrate(db, MIGRATIONS);
        assert.equal(db.prepare('SELECT asked_verdict FROM autocompact_decision').get()?.['asked_verdict'], null);
        assert.equal(db.prepare('SELECT requested, asked_verdict FROM autocompact_decision_readable').get()?.['requested'], 0);
        assert.equal(db.prepare('SELECT gate FROM autocompact_skip_readable').get()?.['gate'], 'in-flight');
        for (const [index, gate] of SKIP_GATES.entries()) {
            db.prepare('INSERT INTO autocompact_skip (tab_id, pane, agent, at, gate) VALUES (?, ?, ?, ?, ?)').run('w1:t1', `w1:p${index + 3}`, 'claude', index + 3, gate);
        }
        assert.throws(() => db.exec("INSERT INTO autocompact_skip (tab_id, pane, agent, at, gate) VALUES ('w1:t1', 'w1:p4', 'claude', 4, 'not-a-gate')"), /CHECK/);
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
        db.close();
    });

    test('migration 15 from a v14 database: every compact_ask row is a settled compact ask, none is unfinished; upgraded == fresh', () => {
        const dir = scratchDir('v14');
        try {
            const path = join(dir, 'tab-recap.db');
            const old = openDatabase(fsPathOf(path), MIGRATIONS.slice(0, 14));
            assert.equal(old.kind, 'ready');
            old.db.exec("INSERT INTO compact_ask (tool, id, pane, at) VALUES ('coordinator', 'r7', 'w1:p1', 5), ('reviewer', 'r8', 'w1:p2', 6)");
            old.db.close();
            const opened = openDatabase(fsPathOf(path));
            assert.equal(opened.kind, 'ready');
            const { db } = opened;
            assert.equal(versionOf(db), MIGRATIONS.length);
            assert.deepEqual(db.prepare('SELECT exchange, requester, id, pane, at, ref, outcome FROM ask ORDER BY id').all().map((row) => [row['exchange'], row['requester'], row['id'], row['pane'], row['at'], row['ref'], row['outcome']]), [
                ['compact', 'coordinator', 'r7', 'w1:p1', 5, null, 'settled'],
                ['compact', 'reviewer', 'r8', 'w1:p2', 6, null, 'settled'],
            ]);
            assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'compact_ask'").get(), null, 'compact_ask is gone');
            const store = storeOver(db);
            assert.deepEqual(store.asks.unfinished(), [], 'no copied row is interrupted');
            assert.equal(store.asks.seen(COMPACT_EXCHANGE, must(toolName('coordinator')), rid('r7')), 'seen', 'a seen id stays seen');
            assert.deepEqual(shapeOf(db), shapeOf(freshDb()), 'upgraded == fresh');
            assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
            db.close();
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    test('migration 16 upgrades a v15 store with a compaction row: the row survives as not queued, and the flag takes only 0 or 1', () => {
        const old = openDatabase(fsPathOf(IN_MEMORY), MIGRATIONS.slice(0, 15));
        assert.equal(old.kind, 'ready');
        old.db.exec("INSERT INTO tab (id, first_seen, last_seen) VALUES ('w1:t1', 1, 2)");
        old.db.exec("INSERT INTO compaction (id, tab_id, pane, agent, stage, started_at, stage_at) VALUES (X'00000000000000000000000000000001', 'w1:t1', 'w1:p1', 'claude', 'compacting', 1, 1)");
        const { db } = old;
        migrate(db, MIGRATIONS);
        assert.equal(db.prepare('SELECT queued FROM compaction').get()?.['queued'], 0);
        db.exec('UPDATE compaction SET queued = 1');
        assert.equal(db.prepare('SELECT queued FROM compaction').get()?.['queued'], 1);
        assert.throws(() => db.exec('UPDATE compaction SET queued = 2'), /CHECK/);
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
        db.close();
    });

    test('migration 18 upgrades a v17 store with a decision: the row reads as not recorded, the readable view shows the column, and only the three statuses are accepted', () => {
        const old = openDatabase(fsPathOf(IN_MEMORY), MIGRATIONS.slice(0, 17));
        assert.equal(old.kind, 'ready');
        old.db.exec("INSERT INTO tab (id, first_seen, last_seen) VALUES ('w1:t1', 1, 2)");
        old.db.exec("INSERT INTO autocompact_decision (id, tab_id, pane, agent, at, mode, share, tokens, window, gate, verdict, answers) VALUES (X'00000000000000000000000000000001', 'w1:t1', 'w1:p1', 'claude', 1, 'on', 60, 600000, 1000000, 'ask', 'compact', '{}')");
        const { db } = old;
        migrate(db, MIGRATIONS);
        assert.equal(db.prepare('SELECT lane_status FROM autocompact_decision').get()?.['lane_status'], null);
        assert.equal(db.prepare('SELECT lane_status FROM autocompact_decision_readable').get()?.['lane_status'], null);
        for (const [index, status] of SESSION_STATUSES.entries()) {
            db.prepare("INSERT INTO autocompact_decision (id, tab_id, pane, agent, at, mode, share, tokens, window, gate, verdict, answers, lane_status) VALUES (?, 'w1:t1', 'w1:p2', 'claude', 2, 'on', 60, 600000, 1000000, 'ask', 'compact', '{}', ?)").run(Uint8Array.from({ length: 16 }, (_, at) => (at === 15 ? index + 2 : 0)), status);
        }
        assert.throws(() => db.exec("UPDATE autocompact_decision SET lane_status = 'blocked'"), /CHECK/);
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
        db.close();
    });
});

describe('handoff and closed-lane migrations (17 and 19)', () => {
    test('migration 17 from the previous version keeps every request and compaction row; the database ends at the latest version; upgraded == fresh', () => {
        const dir = scratchDir('handoff-upgrade');
        try {
            const path = join(dir, 'tab-recap.db');
            const old = openDatabase(fsPathOf(path), MIGRATIONS.slice(0, 18));
            assert.equal(old.kind, 'ready');
            old.db.exec("INSERT INTO tab (id, first_seen, last_seen) VALUES ('w1:t1', 1, 1)");
            old.db.exec("INSERT INTO compaction (id, tab_id, pane, agent, stage, started_at, stage_at, finished_at) VALUES (X'0190a0b1c2d3e4f5a6b7c8d9e0f1a2b3', 'w1:t1', 'w1:p1', 'claude', 'failed', 5, 6, 6)");
            old.db.exec("INSERT INTO request (id, at, kind, target, hidden, pane, note, origin, answer) VALUES (X'0190a0b1c2d3e4f5a6b7c8d9e0f1a2b4', 2, 'refresh', 'w1:t1', NULL, NULL, NULL, 'operator', NULL), (X'0190a0b1c2d3e4f5a6b7c8d9e0f1a2b5', 3, 'compact', 'w1:t1', NULL, 'w1:p2', 'the note', 'request', 'r9')");
            old.db.close();
            const opened = openDatabase(fsPathOf(path));
            assert.equal(opened.kind, 'ready');
            const { db } = opened;
            assert.equal(versionOf(db), MIGRATIONS.length);
            assert.deepEqual(db.prepare('SELECT at, kind, target, pane, note, origin, answer, to_pane, refresh_first FROM request ORDER BY at').all().map((row) => Object.values(row)), [
                [2, 'refresh', 'w1:t1', null, null, 'operator', null, null, 0],
                [3, 'compact', 'w1:t1', 'w1:p2', 'the note', 'request', 'r9', null, 0],
            ]);
            assert.equal(db.prepare('SELECT COUNT(*) AS n FROM compaction').get()?.['n'], 1, 'the compaction row is kept');
            assert.deepEqual(shapeOf(db), shapeOf(freshDb()), 'upgraded == fresh');
            assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
            db.close();
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    test('a handoff request needs a source pane and a target pane; the refresh flag and target pane belong to handoff rows only', () => {
        const db = freshDb();
        rejectsConstraint(() => insertRequest(db, { kind: 'handoff', pane: 'w1:p1' }));
        rejectsConstraint(() => insertRequest(db, { kind: 'handoff', to_pane: 'w1:p2' }));
        insertRequest(db, { kind: 'handoff', pane: 'w1:p1', to_pane: 'w1:p2', refresh_first: 1, note: 'the note' });
        insertRequest(db, { kind: 'handoff', pane: 'w1:p1', to_pane: 'w1:p3', answer: 'r1' });
        rejectsConstraint(() => insertRequest(db, { kind: 'refresh', to_pane: 'w1:p2' }));
        rejectsConstraint(() => insertRequest(db, { kind: 'refresh', refresh_first: 1 }));
        rejectsConstraint(() => insertRequest(db, { kind: 'compact', pane: 'w1:p1', to_pane: 'w1:p2', refresh_first: 1 }));
        rejectsConstraint(() => insertRequest(db, { kind: 'compact', pane: 'w1:p1', refresh_first: 1 }));
        rejectsConstraint(() => insertRequest(db, { kind: 'refresh', pane: 'w1:p1' }));
        insertRequest(db, { kind: 'compact', pane: 'w1:p1', note: 'ok', answer: 'r2' });
        assert.equal(db.prepare("SELECT COUNT(*) AS n FROM request WHERE kind = 'handoff'").get()?.['n'], 2);
        db.close();
    });

    test('the request view shows the new columns and handoff_answer enforces outcome/reason pairing', () => {
        const db = freshDb();
        insertRequest(db, { kind: 'handoff', pane: 'w1:p1', to_pane: 'w1:p2', refresh_first: 1 });
        const row = db.prepare('SELECT kind, pane, to_pane, refresh_first, length(id) AS id_length FROM request_readable').get();
        assert.deepEqual({ ...row }, { kind: 'handoff', pane: 'w1:p1', to_pane: 'w1:p2', refresh_first: 1, id_length: 36 });
        const id = ids.next();
        const answer = db.prepare('INSERT INTO handoff_answer (id, at, outcome, reason) VALUES (?, ?, ?, ?)');
        rejectsConstraint(() => answer.run(id, 1, 'delivered', 'interrupted'));
        rejectsConstraint(() => answer.run(id, 1, 'failed', null));
        rejectsConstraint(() => answer.run(id, 1, 'pending', null));
        answer.run(id, 1, 'delivered', null);
        rejectsConstraint(() => answer.run(id, 2, 'failed', 'interrupted'));
        answer.run(ids.next(), 2, 'failed', 'interrupted');
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM handoff_answer_readable').get()?.['n'], 2);
        db.close();
    });

    test('migration 19 from the previous version keeps every lane and request row, leaves since and closed_at null, ends with the fresh shape, and backs up as version 18', () => {
        const dir = scratchDir('closed-lane-upgrade');
        try {
            const path = join(dir, 'tab-recap.db');
            const old = openDatabase(fsPathOf(path), MIGRATIONS.slice(0, 18));
            assert.equal(old.kind, 'ready');
            old.db.exec("INSERT INTO tab (id, first_seen, last_seen) VALUES ('w1:t1', 1, 1)");
            old.db.exec("INSERT INTO lane (tab_id, pane, position, agent, status) VALUES ('w1:t1', 'w1:p1', 0, 'claude', 'idle')");
            old.db.exec("INSERT INTO request (id, at, kind, target, hidden, pane, note, origin, answer, to_pane, refresh_first) VALUES (X'0190a0b1c2d3e4f5a6b7c8d9e0f1a2b4', 2, 'handoff', 'w1:t1', NULL, 'w1:p1', NULL, 'operator', NULL, 'w1:p2', 0)");
            old.db.close();
            const opened = openDatabase(fsPathOf(path));
            assert.equal(opened.kind, 'ready');
            const { db } = opened;
            assert.equal(versionOf(db), MIGRATIONS.length);
            assert.deepEqual(db.prepare('SELECT pane, since FROM lane').all().map((row) => Object.values(row)), [['w1:p1', null]]);
            assert.deepEqual(db.prepare('SELECT kind, closed_at FROM request').all().map((row) => Object.values(row)), [['handoff', null]]);
            assert.deepEqual(shapeOf(db), shapeOf(freshDb()), 'upgraded == fresh');
            assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
            assert.deepEqual(backupsOf(path).map((file) => file.slice(path.length)), ['.v18.bak']);
            db.close();
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    test('closed_lane CHECKs, views, indexes, cascades, and handoff closed_at constraint hold', () => {
        const db = freshDb();
        seedTab(db, 'w1:t1');
        rejectsConstraint(() => db.prepare("INSERT INTO request (id, at, kind, target, closed_at) VALUES (?, 1, 'refresh', 'w1:t1', 5)").run(ids.next()));
        insertHandoff(db, 5);
        insertHandoff(db, null);
        assert.equal(countOf(db, 'request'), 2);
        const task = seedTask(db, 'k1');
        rejectsConstraint(() => insertClosed(db, { name: 'the name' }));
        rejectsConstraint(() => insertClosed(db, { closedAt: -1 }));
        rejectsConstraint(() => insertClosed(db, { task: ids.next() }));
        insertClosed(db, { task, name: 'the name', closedAt: 7 });
        insertClosed(db, { pane: 'w1:p2', closedAt: 8 });
        assert.equal(countOf(db, 'closed_lane'), 2);
        assert.deepEqual(db.prepare('SELECT task_name, length(task_id) AS length FROM closed_lane_readable WHERE closed_at = 7').get(), { task_name: 'the name', length: 36 });
        assert.deepEqual(db.prepare('SELECT task_id FROM closed_lane_readable WHERE closed_at = 8').get(), { task_id: null });
        assert.deepEqual(db.prepare("SELECT closed_at FROM request_readable WHERE kind = 'handoff' AND closed_at IS NOT NULL").get(), { closed_at: 5 });
        const indexes = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'closed_lane' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((row) => row['name']);
        assert.deepEqual(indexes, ['closed_lane_by_closed_at', 'closed_lane_by_task']);
        db.prepare('DELETE FROM task WHERE id = ?').run(task);
        assert.equal(countOf(db, 'closed_lane'), 1);
        db.prepare('DELETE FROM tab WHERE id = ?').run('w1:t1');
        assert.equal(countOf(db, 'closed_lane'), 0);
        db.close();
    });
});

describe('migrations 21 to 25 (tab_host, merged_store, session scopes, proposal, feed_cursor)', () => {
    test('migrating a v20 store adds tab_host, keeps every row, and reaches latest version', () => {
        const root = mkdtempSync(join(tmpdir(), 'migration-021-'));
        try {
            const path = v20Store(root);
            const before = dumpOf(path);
            assert.equal(before.version, 20);
            assert.equal(Object.keys(before.tables).length, 30);
            assert.ok((before.tables['tab'] ?? []).length === 2 && (before.tables['lane'] ?? []).length === 2 && (before.tables['run'] ?? []).length > 0);
            const stepped = openDatabase(fsPathOf(path), MIGRATIONS.slice(0, 21));
            assert.equal(stepped.kind, 'ready');
            closeDatabase(stepped.db);
            const afterStep = dumpOf(path);
            assert.deepEqual(sameRows(before, afterStep, Object.keys(before.tables)), []);
            assert.ok('tab_host' in afterStep.tables);
            assert.deepEqual(afterStep.tables['tab_host'] ?? [], []);
            assert.equal(afterStep.version, 21);
            const latest = openDatabase(fsPathOf(path), MIGRATIONS);
            assert.equal(latest.kind, 'ready');
            closeDatabase(latest.db);
            const afterAll = dumpOf(path);
            assert.equal(afterAll.version, latestVersion(MIGRATIONS));
            assert.deepEqual(afterAll.tables['tab_host'] ?? [], []);
            assert.deepEqual(sameRows(before, afterAll, Object.keys(before.tables)), []);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    const tableAdditions: readonly { readonly version: number; readonly tables: readonly string[]; readonly expectedBeforeCount?: number; readonly checkFilled?: boolean }[] = [
        { version: 22, tables: ['merged_store'], expectedBeforeCount: 31, checkFilled: true },
        { version: 23, tables: ['adopted_fact', 'origin_shadow', 'scope_lane', 'session_origin', 'session_scope'] },
        { version: 24, tables: ['proposal'] },
        { version: 25, tables: ['feed_cursor'] },
    ];

    for (const spec of tableAdditions) {
        test(`migrating to ${spec.version} keeps every row and adds empty tables: ${spec.tables.join(', ')}`, () => {
            const dir = scratchDir(`migration-${spec.version}`);
            try {
                const file = join(dir, 'tab-recap.db');
                const old = storeAt(file, MIGRATIONS.slice(0, spec.version - 1));
                terminalFixture(old);
                claimAsTerminal(old, TERMINAL_LANE.tab);
                old.close();
                const before = dumpOf(file);
                assert.equal(before.version, spec.version - 1);
                if (spec.expectedBeforeCount !== undefined) {
                    assert.equal(Object.keys(before.tables).length, spec.expectedBeforeCount);
                }
                if (spec.checkFilled === true) {
                    assert.ok(Object.values(before.tables).filter((rows) => rows.length > 0).length >= 15, 'the fixture fills most tables');
                }
                storeAt(file, MIGRATIONS.slice(0, spec.version)).close();
                const after = dumpOf(file);
                assert.equal(after.version, spec.version);
                assert.deepEqual(sameRows(before, after, Object.keys(before.tables)), []);
                assert.deepEqual(Object.keys(after.tables).filter((name) => !(name in before.tables)).toSorted(), [...spec.tables].toSorted());
                assert.deepEqual(spec.tables.flatMap((name) => after.tables[name] ?? []), []);
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        });
    }

    test('a feed cursor is written, read back, replaced and forgotten', () => {
        const dir = scratchDir('feed-cursor');
        try {
            const store = storeAt(join(dir, 'tab-recap.db'));
            const session = must(parseSessionId('s-1'));
            assert.equal(store.feedCursors.read(session), null);
            store.feedCursors.write(session, { since: instant(100), restore: 'pending' }, instant(100));
            assert.deepEqual(store.feedCursors.read(session), { since: instant(100), restore: 'pending' });
            store.feedCursors.write(session, { since: instant(200), restore: 'done' }, instant(200));
            assert.deepEqual(store.feedCursors.read(session), { since: instant(200), restore: 'done' });
            store.feedCursors.forgetBefore(instant(150));
            assert.deepEqual(store.feedCursors.read(session), { since: instant(200), restore: 'done' });
            store.feedCursors.forgetBefore(instant(250));
            assert.equal(store.feedCursors.read(session), null);
            store.close();
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});
