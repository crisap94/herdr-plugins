import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { instant, must, parseDirectory, textOf, type Count, type Text } from '@stateforge-labs/session-ledger';
import { importSessions, type Imported, type ImportRequest } from '#src/adapters/db/merge/session-import.ts';
import { LAPTOP_BOUND_TABLES, type TabNotes } from '#src/adapters/db/merge/session-extract.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { parseSessionId } from '#src/recap/domain/ids.ts';
import { scratchDir } from '#test/db/support.ts';
import { tabId } from '#test/support/ids.ts';
import { dumpOf } from '#test/unify/store-dump.ts';
import { ADOPT_START, PAIR, PAIR_SESSION, SPLIT, SPLIT_ADOPTED, SPLIT_SESSION, laneOfReader, pairFixture, scopeOfSession, sourceIn, splitFixture, storeWithClock } from '#test/unify/adoption-world.ts';

const LAPTOP = '/home/olduser/.claude/projects/-home-olduser-work';
const MOVE = { from: textOf('/home/olduser'), to: textOf('/home/newuser') };
const NOW = ADOPT_START + 7_200_000;
const UNKNOWN = '0000aaaa-1111-2222-3333-444455556666';
const TARGET_VIEW = { tab: 'tbd0000000000000000000000000000077', pane: 't77' };

const rowsOf = (file: string, query: string): readonly Record<string, unknown>[] => {
    const db = new Database(file, { readonly: true });
    try {
        return db.prepare(query).all();
    } finally {
        db.close();
    }
};

const countOfRows = (file: string, query: string): number => Number(rowsOf(file, query)[0]?.['n'] ?? 0);

const hexIds = (file: string, query: string): readonly string[] => rowsOf(file, query).map((row) => Buffer.from(row['id'] as Uint8Array).toString('hex')).toSorted();

const rowsOfOutcome = (outcome: Imported): ReadonlyMap<Text, Count> => (outcome.kind === 'failed' ? new Map() : outcome.report.rows);

describe('import-sessions copies the notes of chosen sessions from another store', () => {
    let dir: string;
    let root: string;
    let source: string;
    let lines: string[];

    const target = (): string => join(root, 'tab-recap.db');

    const run = (sessions: readonly string[], tabNotes: TabNotes = 'skip', write: ImportRequest['write'] = 'write', rewrite: ImportRequest['rewrite'] = MOVE): Imported => importSessions({
        root: must(parseDirectory(root)), source: fsPathOf(source), sessions: sessions.map((id) => must(parseSessionId(id))), tabNotes, write, now: instant(NOW),
        rewrite, log: (line: Text): void => { lines.push(line); },
    });

    const buildSource = (): void => {
        const store = storeWithClock(source, NOW);
        splitFixture(store, sourceIn(LAPTOP, SPLIT_SESSION));
        pairFixture(store, sourceIn(LAPTOP, PAIR_SESSION));
        store.scopes.enable();
        store.scopes.attach(tabId(PAIR.desk.tab), [laneOfReader(PAIR.desk, PAIR_SESSION)]);
        store.checkpoint();
        store.close();
    };

    const buildTarget = (bareScope: 'bare-scope' | 'empty'): void => {
        const store = storeWithClock(target(), NOW);
        if (bareScope === 'bare-scope') {
            store.scopes.enable();
            store.scopes.attach(tabId(TARGET_VIEW.tab), [laneOfReader(TARGET_VIEW, PAIR_SESSION)]);
        }
        store.checkpoint();
        store.close();
    };

    beforeEach(() => {
        dir = scratchDir('e2e-142');
        root = join(dir, 'root');
        mkdirSync(root, { recursive: true });
        source = join(dir, 'laptop.db');
        lines = [];
        buildSource();
    });

    afterEach(() => {
        rmSync(dir, { recursive: true, force: true });
    });

    test('the scope notes land with the same ids, rewritten paths and no laptop-bound rows', () => {
        buildTarget('empty');
        const scope = scopeOfSession(PAIR_SESSION);
        const outcome = run([PAIR_SESSION, SPLIT_SESSION, UNKNOWN]);
        assert.equal(outcome.kind, 'imported', JSON.stringify(outcome) + lines.join('\n'));
        assert.deepEqual(outcome.report.selection.scoped, [PAIR_SESSION]);
        assert.deepEqual(outcome.report.selection.tabFiled, [SPLIT_SESSION]);
        assert.deepEqual(outcome.report.selection.missing, [UNKNOWN]);
        const factQuery = `SELECT id FROM fact WHERE tab_id = '${scope}'`;
        assert.ok(hexIds(source, factQuery).length > 0);
        assert.deepEqual(hexIds(target(), factQuery), hexIds(source, factQuery));
        assert.equal(outcome.report.rows.get(textOf('fact')), hexIds(source, factQuery).length);
        const sources = rowsOf(target(), 'SELECT source FROM transcript').map((row) => String(row['source']));
        assert.ok(sources.length > 0);
        assert.ok(sources.every((path) => path === '' || path.startsWith('/home/newuser/.claude/projects/-home-newuser-work/')), sources.join('\n'));
        assert.equal(countOfRows(target(), "SELECT count(*) AS n FROM tab WHERE id NOT LIKE 'ss:%'"), 0, 'no laptop view tab comes along');
        assert.equal(countOfRows(target(), `SELECT count(*) AS n FROM tab WHERE last_seen < ${NOW}`), 0, 'an imported tab counts as seen at the import, so retention keeps it');
        for (const table of LAPTOP_BOUND_TABLES) {
            assert.equal(countOfRows(target(), `SELECT count(*) AS n FROM ${table}`), 0, table);
        }
        assert.deepEqual(rowsOf(target(), 'PRAGMA foreign_key_check'), []);
        assert.ok(existsSync(outcome.backup));
        assert.equal(readFileSync(`${outcome.backup}.sha256`, 'utf8').trim(), createHash('sha256').update(readFileSync(outcome.backup)).digest('hex'));
        assert.deepEqual(readdirSync(join(root, 'merge')).filter((name) => name.startsWith('import-')), [], 'the extract is removed');
    });

    test('the rewrite changes whole path segments only, never a longer home name', () => {
        buildTarget('empty');
        assert.equal(run([PAIR_SESSION], 'skip', 'write', { from: textOf('/home/old'), to: textOf('/home/new') }).kind, 'imported', lines.join('\n'));
        const sources = rowsOf(target(), 'SELECT source FROM transcript').map((row) => String(row['source'])).filter((path) => path !== '');
        assert.ok(sources.length > 0);
        assert.ok(sources.every((path) => path.startsWith(`${LAPTOP}/`)), sources.join('\n'));
    });

    test('a session that has notes here already is left alone', () => {
        buildTarget('empty');
        assert.equal(run([PAIR_SESSION]).kind, 'imported');
        const before = dumpOf(target());
        const again = run([PAIR_SESSION]);
        assert.equal(again.kind, 'imported', JSON.stringify(again) + lines.join('\n'));
        assert.deepEqual(again.report.selection.present, [PAIR_SESSION]);
        assert.deepEqual(again.report.selection.scoped, []);
        const after = dumpOf(target());
        assert.deepEqual(after.tables['fact'], before.tables['fact']);
    });

    test('a bare scope here keeps its own pin and gets the notes', () => {
        buildTarget('bare-scope');
        const scope = scopeOfSession(PAIR_SESSION);
        const pinBefore = rowsOf(target(), `SELECT pinned_tab, pinned_pane FROM session_scope WHERE scope_id = '${scope}'`);
        assert.equal(pinBefore.length, 1);
        assert.equal(run([PAIR_SESSION]).kind, 'imported', lines.join('\n'));
        assert.deepEqual(rowsOf(target(), `SELECT pinned_tab, pinned_pane FROM session_scope WHERE scope_id = '${scope}'`), pinBefore);
        assert.equal(countOfRows(target(), `SELECT count(*) AS n FROM fact WHERE tab_id = '${scope}'`), countOfRows(source, `SELECT count(*) AS n FROM fact WHERE tab_id = '${scope}'`));
    });

    test('a dry run over a bare scope counts only the rows a write adds', () => {
        buildTarget('bare-scope');
        const planned = rowsOfOutcome(run([PAIR_SESSION], 'skip', 'dry-run'));
        const written = rowsOfOutcome(run([PAIR_SESSION]));
        assert.ok(planned.size > 0, lines.join('\n'));
        assert.deepEqual([...planned], [...written]);
        assert.equal(planned.has(textOf('session_scope')), false);
    });

    test('a dry run reports the rows and writes nothing', () => {
        buildTarget('empty');
        const before = dumpOf(target());
        const outcome = run([PAIR_SESSION], 'skip', 'dry-run');
        assert.equal(outcome.kind, 'planned');
        assert.ok((outcome.report.rows.get(textOf('fact')) ?? 0) > 0);
        assert.deepEqual(dumpOf(target()), before);
        assert.equal(existsSync(join(root, 'import')), false, 'no backup for a dry run');
    });

    test('with tab notes as origin, the laptop tabs come along and the session adopts its own notes on its first attach', () => {
        buildTarget('empty');
        const outcome = run([SPLIT_SESSION], 'origin');
        assert.equal(outcome.kind, 'imported', JSON.stringify(outcome) + lines.join('\n'));
        assert.deepEqual([...outcome.report.selection.originTabs].toSorted(), [SPLIT.desk.tab, SPLIT.w29.tab, SPLIT.w2A.tab, SPLIT.w2C.tab].toSorted());
        const store = storeWithClock(target(), NOW);
        try {
            store.scopes.enable();
            store.scopes.attach(tabId(TARGET_VIEW.tab), [laneOfReader(TARGET_VIEW, SPLIT_SESSION)]);
            assert.equal(countOfRows(target(), `SELECT count(*) AS n FROM adopted_fact WHERE scope_id = '${scopeOfSession(SPLIT_SESSION)}'`), SPLIT_ADOPTED);
        } finally {
            store.close();
        }
    });

    test('with tab notes as origin, a tab-filed session that has notes here already is left alone', () => {
        buildTarget('empty');
        assert.equal(run([SPLIT_SESSION], 'origin').kind, 'imported', lines.join('\n'));
        const store = storeWithClock(target(), NOW);
        try {
            store.scopes.enable();
            store.scopes.attach(tabId(TARGET_VIEW.tab), [laneOfReader(TARGET_VIEW, SPLIT_SESSION)]);
            store.checkpoint();
        } finally {
            store.close();
        }
        const again = run([SPLIT_SESSION], 'origin');
        assert.equal(again.kind, 'imported', lines.join('\n'));
        const { selection } = again.report;
        assert.deepEqual([selection.present, selection.tabFiled, selection.originTabs], [[SPLIT_SESSION], [], []]);
        assert.equal(countOfRows(target(), `SELECT count(*) AS n FROM adopted_fact WHERE scope_id = '${scopeOfSession(SPLIT_SESSION)}'`), SPLIT_ADOPTED);
    });
});
