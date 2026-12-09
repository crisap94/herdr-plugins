import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { Database } from 'bun:sqlite';
import { eq, sql } from 'drizzle-orm';
import { closeDatabase, connect, writeTransaction } from '@stateforge-labs/session-ledger-sqlite/unstable/connection.ts';
import { latestVersion, migrate, versionOf } from '@stateforge-labs/session-ledger-sqlite/unstable/migrate.ts';
import { countOf, failureCauseOf, instant, must, parseText, parseThrown, type Count, type Directory, type Instant, type Text } from '@stateforge-labs/session-ledger';
import { fsPathOf, type FsPath } from '#src/recap/domain/fs-path.ts';
import { databaseFile } from '../database.ts';
import { mergedStore } from '../drizzle/index.ts';
import { ormOf, type Orm } from '../orm.ts';
import { MIGRATIONS } from '../schema/index.ts';
import { stampOf } from './rollback-point.ts';

export const MERGE_FOLDER = 'merge';

export type MergePrecondition = 'the caller holds the daemon lock and no daemon has the desktop store open';

export type MergedStoreKind = 'desktop store' | 'session extract';

export interface MergeRequest {
    readonly root: Directory;
    readonly from: Directory;
    readonly log: (line: Text) => void;
    readonly now: Instant;
    readonly precondition: MergePrecondition;
    readonly plans?: TablePlans;
    readonly kind?: MergedStoreKind;
}

export type Merged =
    | { readonly kind: 'nothing' }
    | { readonly kind: 'already'; readonly at: Instant }
    | { readonly kind: 'newer'; readonly found: Count }
    | { readonly kind: 'aborted'; readonly table: Text; readonly why: Text }
    | { readonly kind: 'merged'; readonly rows: Count; readonly sha256: Text };

export type Plan = 'skip' | 'keep-ours' | 'claim-desktop' | 'insert';

export type TablePlans = ReadonlyMap<Text, Plan>;

const NO_PLANS: TablePlans = new Map();

const PLANS: Readonly<Record<string, Plan>> = {
    column_state: 'skip',
    store_meta: 'skip',
    merged_store: 'skip',
    request: 'skip',
    worktree_status: 'keep-ours',
    tab_host: 'claim-desktop',
};

const planOf = (table: Text, plans: TablePlans): Plan => plans.get(table) ?? PLANS[table] ?? 'insert';

class MergeAbort extends Error {
    readonly table: Text;
    readonly why: Text;

    constructor(table: Text, why: Text) {
        super(`${table} ${why}`);
        this.table = table;
        this.why = why;
    }
}

interface Named {
    readonly name: Text;
}

interface Parent {
    readonly parent: Text;
}

const MERGE_TABLE = must(parseText('merge'));
const SCHEMA_TABLE = must(parseText('schema'));

type Schema = 'main' | 'd';

type RootState = Instant | 'not-ready' | null;

interface MergeRecord {
    readonly path: Text;
    readonly version: Count;
    readonly sha256: Text;
    readonly at: Instant;
}

function tablesIn(orm: Orm, schema: Schema): readonly Text[] {
    return orm.all<Named>(sql`SELECT name FROM ${sql.identifier(schema)}.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).map((row) => row.name);
}

function parentsFirst(orm: Orm, tables: readonly Text[]): readonly Text[] {
    const parents = new Map(tables.map((table) => [table, orm.all<Parent>(sql`SELECT DISTINCT "table" AS parent FROM pragma_foreign_key_list(${table})`).map((row) => row.parent).filter((parent) => parent !== table)]));
    const ordered: Text[] = [];
    const placed = new Set<Text>();
    while (ordered.length < tables.length) {
        const ready = tables.filter((table) => !placed.has(table) && (parents.get(table) ?? []).every((parent) => placed.has(parent) || !parents.has(parent)));
        if (ready.length === 0) {
            throw new MergeAbort(SCHEMA_TABLE, must(parseText('the foreign keys form a cycle')));
        }
        ready.forEach((table) => { ordered.push(table); placed.add(table); });
    }
    return ordered;
}

interface Changed {
    readonly n: Count;
}

const changesOf = (orm: Orm): Count => orm.all<Changed>(sql`SELECT changes() AS n`)[0]?.n ?? countOf(0);

function copyRows(orm: Orm, table: Text, plan: Plan): Count {
    if (plan === 'skip') {
        return countOf(0);
    }
    if (plan === 'claim-desktop') {
        orm.run(sql`INSERT OR IGNORE INTO main.tab_host (tab_id, host) SELECT id, 'desktop' FROM d.tab`);
        return changesOf(orm);
    }
    const columns = sql.join(orm.all<Named>(sql`SELECT name FROM pragma_table_info(${table})`).map((row) => sql.identifier(row.name)), sql`, `);
    const verb = plan === 'keep-ours' ? sql`INSERT OR IGNORE INTO` : sql`INSERT INTO`;
    orm.run(sql`${verb} main.${sql.identifier(table)} (${columns}) SELECT ${columns} FROM d.${sql.identifier(table)}`);
    return changesOf(orm);
}

function mergeRows(orm: Orm, record: MergeRecord, plans: TablePlans): Count {
    const ours = tablesIn(orm, 'main');
    const stray = tablesIn(orm, 'd').find((table) => !ours.includes(table));
    if (stray !== undefined) {
        throw new MergeAbort(stray, must(parseText(`unknown table ${stray}`)));
    }
    let rows = 0;
    for (const table of parentsFirst(orm, ours)) {
        try {
            rows += copyRows(orm, table, planOf(table, plans));
        } catch (error) {
            throw new MergeAbort(table, must(parseText(error instanceof Error && error.cause instanceof Error ? `${failureCauseOf(parseThrown(error))} (${failureCauseOf(parseThrown(error.cause))})` : failureCauseOf(parseThrown(error)))));
        }
    }
    const broken = orm.all<Parent>(sql`SELECT "table" AS parent FROM pragma_foreign_key_check`);
    if (broken.length > 0) {
        throw new MergeAbort(broken[0]?.parent ?? SCHEMA_TABLE, must(parseText('a row breaks a foreign key')));
    }
    orm.insert(mergedStore).values({ path: record.path, userVersion: record.version, rows, sha256: record.sha256, at: record.at }).run();
    return countOf(rows);
}

const shaOfBytes = (path: FsPath): Text => must(parseText(createHash('sha256').update(readFileSync(path)).digest('hex')));

function copyOf(source: FsPath, root: Directory, now: Instant): FsPath {
    const folder = join(root, MERGE_FOLDER);
    mkdirSync(folder, { recursive: true });
    const copy = fsPathOf(join(folder, `desktop-${stampOf(now)}.db`));
    copyFileSync(source, copy, constants.COPYFILE_EXCL);
    const wal = `${source}-wal`;
    if (existsSync(wal) && statSync(wal).size > 0) {
        copyFileSync(wal, `${copy}-wal`, constants.COPYFILE_EXCL);
    }
    return copy;
}

const removeCopy = (copy: FsPath): void => {
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
        rmSync(`${copy}${suffix}`, { force: true });
    }
};

function versionOfCopy(copy: FsPath): Count {
    const db = connect(copy);
    try {
        const found = versionOf(db);
        if (found < latestVersion(MIGRATIONS)) {
            migrate(db, MIGRATIONS);
        }
        return countOf(found);
    } finally {
        closeDatabase(db);
    }
}

function alreadyMerged(db: Database, path: Text): Instant | null {
    const found = ormOf(db).select({ at: mergedStore.at }).from(mergedStore).where(eq(mergedStore.path, path)).get();
    return found === undefined ? null : instant(found.at);
}

function intoRoot(root: Directory, copy: FsPath, record: MergeRecord, plans: TablePlans): Count {
    const db = connect(databaseFile(root));
    let attached = false;
    try {
        ormOf(db).run(sql`ATTACH ${copy} AS d`);
        attached = true;
        return writeTransaction(db, () => mergeRows(ormOf(db), record, plans));
    } finally {
        if (attached) {
            db.exec('DETACH d');
        }
        closeDatabase(db);
    }
}

function rootState(root: Directory, path: Text): RootState {
    const db = connect(databaseFile(root));
    try {
        return versionOf(db) === latestVersion(MIGRATIONS) ? alreadyMerged(db, path) : 'not-ready';
    } finally {
        closeDatabase(db);
    }
}

const kindOf = (request: MergeRequest): MergedStoreKind => request.kind ?? 'desktop store';

const plansOf = (request: MergeRequest): TablePlans => request.plans ?? NO_PLANS;

export function mergeStore(request: MergeRequest): Merged {
    const source = fsPathOf(join(request.from, 'tab-recap.db'));
    if (!existsSync(source)) {
        return { kind: 'nothing' };
    }
    const path = must(parseText(realpathSync(source)));
    let copy: FsPath | null = null;
    try {
        const at = rootState(request.root, path);
        if (at === 'not-ready') {
            throw new MergeAbort(MERGE_TABLE, must(parseText(`the root store is not at v${latestVersion(MIGRATIONS)}`)));
        }
        if (at !== null) {
            return { kind: 'already', at };
        }
        const sha256 = shaOfBytes(source);
        copy = copyOf(source, request.root, request.now);
        const version = versionOfCopy(copy);
        if (version > latestVersion(MIGRATIONS)) {
            request.log(must(parseText(`${kindOf(request)} ${path} is newer (v${version}): not merged`)));
            return { kind: 'newer', found: version };
        }
        const rows = intoRoot(request.root, copy, { path, version, sha256, at: request.now }, plansOf(request));
        request.log(must(parseText(`merged ${rows} rows of the ${kindOf(request)} ${path} into the root store`)));
        return { kind: 'merged', rows, sha256 };
    } catch (error) {
        const abort = error instanceof MergeAbort ? error : new MergeAbort(MERGE_TABLE, must(parseText(error instanceof Error && error.cause instanceof Error ? `${failureCauseOf(parseThrown(error))} (${failureCauseOf(parseThrown(error.cause))})` : failureCauseOf(parseThrown(error)))));
        request.log(must(parseText(`merge aborted: ${abort.table} ${abort.why}; nothing changed`)));
        return { kind: 'aborted', table: abort.table, why: abort.why };
    } finally {
        if (copy !== null) {
            removeCopy(copy);
        }
    }
}
