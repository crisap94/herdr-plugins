import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { instant, must, parseDirectory, type Text } from '@stateforge-labs/session-ledger';
import { mergeStore, type Merged } from '#src/adapters/db/merge/store-merge.ts';
import { MIGRATIONS } from '#src/adapters/db/schema/index.ts';
import { scratchDir } from '#test/db/support.ts';
import { DESKTOP_ONE, DESKTOP_TWO, claimAsTerminal, desktopFixture, storeAt, terminalFixture } from '#test/unify/prompt-world.ts';
import { dumpOf, type Dump } from '#test/unify/store-dump.ts';

const NOW = Date.parse('2026-11-02T08:00:00Z');
const SKIPPED = new Set(['column_state', 'store_meta', 'merged_store', 'request', 'tab_host', 'worktree_status']);

interface Entry {
    readonly name: string;
    readonly sha256: string;
    readonly size: number;
    readonly mtime: number;
    readonly mode: number;
}

const shaOf = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');

const entriesOf = (dir: string): readonly Entry[] => readdirSync(dir).toSorted().map((name) => {
    const path = join(dir, name);
    const stat = statSync(path);
    return { name, sha256: stat.isFile() ? shaOf(path) : '', size: stat.size, mtime: stat.mtimeMs, mode: stat.mode };
});

const unionOf = (...lists: readonly (readonly string[] | undefined)[]): readonly string[] => [...new Set(lists.flatMap((list) => list ?? []))].toSorted();

const keyOf = (row: string): string => JSON.stringify((JSON.parse(row) as [string, unknown][]).find(([column]) => column === 'root'));

function settle(file: string): void {
    assert.equal(statSync(`${file}-wal`, { throwIfNoEntry: false })?.size ?? 0, 0);
    rmSync(`${file}-wal`, { force: true });
    rmSync(`${file}-shm`, { force: true });
}

function raw(file: string, statements: (db: Database) => void): void {
    const db = new Database(file);
    try {
        statements(db);
        db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } finally {
        db.close();
    }
    settle(file);
}

describe('the desktop store is merged into the root store once', () => {
    let dir: string;
    let root: string;
    let from: string;
    let spare: string;
    let lines: string[];

    const rootFile = (): string => join(root, 'tab-recap.db');
    const desktopFile = (): string => join(from, 'tab-recap.db');

    const dumpFromCopy = (file: string): Dump => {
        const copy = join(spare, `dump-${readdirSync(spare).length}.db`);
        copyFileSync(file, copy);
        if (existsSync(`${file}-wal`)) {
            copyFileSync(`${file}-wal`, `${copy}-wal`);
        }
        return dumpOf(copy);
    };

    const merge = (): Merged => mergeStore({
        root: must(parseDirectory(root)), from: must(parseDirectory(from)), now: instant(NOW),
        log: (line: Text): void => { lines.push(line); }, precondition: 'the caller holds the daemon lock and no daemon has the desktop store open',
    });

    const buildRoot = (): void => {
        const store = storeAt(rootFile());
        terminalFixture(store);
        store.close();
    };

    const buildDesktop = (migrations = MIGRATIONS): void => {
        const store = storeAt(desktopFile(), migrations);
        desktopFixture(store);
        if (migrations.length >= 21) {
            claimAsTerminal(store, DESKTOP_TWO);
        }
        store.close();
        settle(desktopFile());
    };



    beforeEach(() => {
        dir = scratchDir('e2e-94');
        spare = scratchDir('e2e-94-dumps');
        root = join(dir, 'root');
        from = join(root, 'desktop');
        mkdirSync(from, { recursive: true });
        lines = [];
    });

    afterEach(() => {
        rmSync(dir, { recursive: true, force: true });
        rmSync(spare, { recursive: true, force: true });
    });

    test('the desktop rows land in the root store with the same ids and bytes', () => {
        buildRoot();
        buildDesktop();
        const r0 = dumpFromCopy(rootFile());
        const d0 = dumpFromCopy(desktopFile());
        const merged = merge();
        assert.equal(merged.kind, 'merged', lines.join('\n'));
        const after = dumpOf(rootFile());
        assert.equal(after.version, MIGRATIONS.length);
        for (const table of Object.keys(r0.tables).filter((name) => !SKIPPED.has(name))) {
            assert.deepEqual(after.tables[table], unionOf(r0.tables[table], d0.tables[table]), table);
        }
        for (const table of ['column_state', 'store_meta', 'request']) {
            assert.deepEqual(after.tables[table], r0.tables[table], table);
        }
        assert.notDeepEqual(d0.tables['request'], r0.tables['request']);
        assert.notDeepEqual(d0.tables['column_state'], r0.tables['column_state']);
        assert.equal(after.tables['merged_store']?.length, 1);
        const ours = new Set((r0.tables['worktree_status'] ?? []).map(keyOf));
        const theirs = (d0.tables['worktree_status'] ?? []).filter((row) => !ours.has(keyOf(row)));
        assert.equal(theirs.length, 1);
        assert.deepEqual(after.tables['worktree_status'], unionOf(r0.tables['worktree_status'], theirs));
        const claimed = dumpFromCopy(rootFile());
        const desktopRows = [DESKTOP_ONE, DESKTOP_TWO].map((tab) => JSON.stringify([['tab_id', tab], ['host', 'desktop']]));
        assert.deepEqual(claimed.tables['tab_host'], unionOf(r0.tables['tab_host'], desktopRows));
        assert.ok(d0.tables['tab_host']?.includes(JSON.stringify([['tab_id', DESKTOP_TWO], ['host', 'terminal']])));
        assert.ok(!claimed.tables['tab_host'].includes(JSON.stringify([['tab_id', DESKTOP_TWO], ['host', 'terminal']])));
        assert.equal(merged.sha256, shaOf(desktopFile()));
        assert.ok(merged.rows > 0);
    });

    test('the desktop folder is never written', () => {
        buildRoot();
        buildDesktop();
        dumpFromCopy(desktopFile());
        const before = entriesOf(from);
        assert.deepEqual(before.map((entry) => entry.name), ['tab-recap.db']);
        assert.equal(merge().kind, 'merged', lines.join('\n'));
        assert.deepEqual(entriesOf(from), before);
    });

    test('a primary-key conflict aborts and changes nothing', () => {
        buildRoot();
        buildDesktop();
        const db = new Database(rootFile(), { readonly: true });
        const taken = db.prepare('SELECT id FROM fact ORDER BY id LIMIT 1').get() as { id: Uint8Array };
        db.close();
        raw(desktopFile(), (desk) => { desk.prepare('UPDATE fact SET id = ? WHERE id = (SELECT min(id) FROM fact)').run(taken.id); });
        const r0 = dumpFromCopy(rootFile());
        dumpFromCopy(desktopFile());
        const before = entriesOf(from);
        const merged = merge();
        assert.equal(merged.kind, 'aborted');
        assert.equal(merged.table, 'fact');
        assert.match(lines.join('\n'), /^merge aborted: fact .+; nothing changed$/m);
        assert.match(merged.why, /^DrizzleError \(SQLiteError: SQLITE_CONSTRAINT/);
        assert.deepEqual(dumpOf(rootFile()), r0);
        assert.deepEqual(r0.tables['merged_store'], []);
        assert.deepEqual(entriesOf(from), before);
        assert.deepEqual(readdirSync(join(root, 'merge')), []);
    });

    test('a second merge is a no-op', () => {
        buildRoot();
        buildDesktop();
        assert.equal(merge().kind, 'merged', lines.join('\n'));
        const once = dumpOf(rootFile());
        const again = merge();
        assert.equal(again.kind, 'already', lines.join('\n'));
        assert.equal(again.at, NOW);
        assert.deepEqual(dumpOf(rootFile()), once);
    });

    test('a desktop copy at an older version is migrated first, as a copy', () => {
        buildRoot();
        buildDesktop(MIGRATIONS.slice(0, 20));
        const sha = shaOf(desktopFile());
        const before = entriesOf(from);
        assert.equal(merge().kind, 'merged', lines.join('\n'));
        const after = dumpOf(rootFile());
        assert.equal(after.tables['merged_store']?.length, 1);
        assert.match(after.tables['merged_store'][0] ?? '', /\["user_version",20\]/);
        assert.equal(shaOf(desktopFile()), sha);
        assert.deepEqual(entriesOf(from), before);
        assert.equal(dumpFromCopy(desktopFile()).version, 20);
    });

    test('a newer desktop store is not merged', () => {
        buildRoot();
        buildDesktop();
        raw(desktopFile(), (desk) => { desk.exec('PRAGMA user_version = 99'); });
        const r0 = dumpFromCopy(rootFile());
        const merged = merge();
        assert.equal(merged.kind, 'newer');
        assert.match(lines.join('\n'), /is newer \(v99\): not merged/);
        assert.deepEqual(dumpOf(rootFile()), r0);
    });

    test('an unknown table aborts', () => {
        buildRoot();
        buildDesktop();
        raw(desktopFile(), (desk) => { desk.exec('CREATE TABLE stray(x)'); });
        const r0 = dumpFromCopy(rootFile());
        const merged = merge();
        assert.equal(merged.kind, 'aborted');
        assert.equal(merged.why, 'unknown table stray');
        assert.deepEqual(dumpOf(rootFile()), r0);
    });

    test('a non-empty desktop -wal is carried into the copy', () => {
        buildRoot();
        const live = join(dir, 'live');
        mkdirSync(live);
        const store = storeAt(join(live, 'tab-recap.db'));
        try {
            desktopFixture(store);
            assert.ok(statSync(join(live, 'tab-recap.db-wal')).size > 0);
            copyFileSync(join(live, 'tab-recap.db'), desktopFile());
            copyFileSync(join(live, 'tab-recap.db-wal'), `${desktopFile()}-wal`);
        } finally {
            store.close();
        }
        const merged = merge();
        assert.equal(merged.kind, 'merged', lines.join('\n'));
        const tabs = dumpOf(rootFile()).tables['tab'] ?? [];
        assert.ok(tabs.some((row) => row.includes(DESKTOP_ONE)));
        assert.ok(tabs.some((row) => row.includes(DESKTOP_TWO)));
    });
});
