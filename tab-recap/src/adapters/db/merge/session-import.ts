import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { connectReadOnly } from '@stateforge-labs/session-ledger-sqlite/unstable/connection.ts';
import { countOf, failureCauseOf, must, parseDirectory, parseText, parseThrown, textOf, type Count, type Directory, type Instant, type Text } from '@stateforge-labs/session-ledger';
import { fsPathOf, type FsPath } from '#src/recap/domain/fs-path.ts';
import type { SessionId } from '#src/recap/domain/ids.ts';
import { databaseFile } from '../database.ts';
import { ormOf } from '../orm.ts';
import { shaOf, stampOf } from './rollback-point.ts';
import { filterExtract, type HomeRewrite, type Selection, type TabNotes } from './session-extract.ts';
import { MERGE_FOLDER, mergeStore, type Plan, type TablePlans } from './store-merge.ts';

export const IMPORT_FOLDER = 'import';

export type ImportWrite = 'write' | 'dry-run';

export interface ImportRequest {
    readonly root: Directory;
    readonly source: FsPath;
    readonly sessions: readonly SessionId[];
    readonly rewrite: HomeRewrite | null;
    readonly tabNotes: TabNotes;
    readonly write: ImportWrite;
    readonly now: Instant;
    readonly log: (line: Text) => void;
}

export interface ImportReport {
    readonly selection: Selection;
    readonly rows: ReadonlyMap<Text, Count>;
}

export type Imported =
    | { readonly kind: 'imported'; readonly report: ImportReport; readonly backup: FsPath }
    | { readonly kind: 'planned'; readonly report: ImportReport }
    | { readonly kind: 'failed'; readonly why: Text };

const IMPORT_PLANS: TablePlans = new Map<Text, Plan>(['tab', 'session_scope', 'tab_host', 'feed_cursor'].map((table) => [textOf(table), 'keep-ours']));

const UNCOUNTED = new Set<Text>(['column_state', 'store_meta', 'merged_store'].map(textOf));

interface Named {
    readonly name: Text;
}

interface Counted {
    readonly n: Count;
}

function countsIn(file: FsPath): ReadonlyMap<Text, Count> {
    const db = connectReadOnly(file);
    try {
        const orm = ormOf(db);
        const tables = orm.all<Named>(sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).map((row) => row.name).filter((name) => !UNCOUNTED.has(name));
        return new Map(tables.map((table) => [table, orm.all<Counted>(sql`SELECT count(*) AS n FROM ${sql.identifier(table)}`)[0]?.n ?? countOf(0)]));
    } finally {
        db.close();
    }
}

const nonZero = (rows: ReadonlyMap<Text, Count>): ReadonlyMap<Text, Count> => new Map([...rows].filter(([, n]) => n > 0));

const added = (before: ReadonlyMap<Text, Count>, after: ReadonlyMap<Text, Count>): ReadonlyMap<Text, Count> =>
    nonZero(new Map([...after].map(([table, n]) => [table, countOf(n - (before.get(table) ?? 0))])));

function vacuumInto(source: FsPath, into: FsPath): void {
    const db = connectReadOnly(source);
    try {
        ormOf(db).run(sql`VACUUM INTO ${into}`);
    } finally {
        db.close();
    }
}

function backUp(root: Directory, mark: Text): FsPath {
    const folder = join(root, IMPORT_FOLDER);
    mkdirSync(folder, { recursive: true });
    const backup = fsPathOf(join(folder, `tab-recap.db.before-import.${mark}`));
    vacuumInto(databaseFile(root), backup);
    const handle = openSync(backup, 'r+');
    try {
        fsyncSync(handle);
    } finally {
        closeSync(handle);
    }
    writeFileSync(`${backup}.sha256`, `${shaOf(backup)}\n`);
    return backup;
}

function extracted(request: ImportRequest, folder: Directory, target: Directory): Selection {
    mkdirSync(folder, { recursive: true });
    const extract = databaseFile(folder);
    vacuumInto(request.source, extract);
    const filtered = filterExtract({ target: databaseFile(target), extract, sessions: request.sessions, rewrite: request.rewrite, tabNotes: request.tabNotes, now: request.now });
    if (filtered.kind === 'newer') {
        throw new Error(`the source store is newer (v${filtered.found}) than this tab-recap`);
    }
    return filtered.selection;
}

type MergedRows = { readonly kind: 'merged'; readonly rows: ReadonlyMap<Text, Count> } | { readonly kind: 'failed'; readonly why: Text };

function mergedInto(root: Directory, folder: Directory, request: ImportRequest): MergedRows {
    const before = countsIn(databaseFile(root));
    const outcome = mergeStore({ root, from: folder, now: request.now, log: request.log, plans: IMPORT_PLANS, kind: 'session extract', precondition: 'the caller holds the daemon lock and no daemon has the desktop store open' });
    if (outcome.kind !== 'merged') {
        return { kind: 'failed', why: must(parseText(outcome.kind === 'aborted' ? `${outcome.table}: ${outcome.why}; nothing changed` : `the merge answered ${outcome.kind}; nothing changed`)) };
    }
    return { kind: 'merged', rows: added(before, countsIn(databaseFile(root))) };
}

function merged(request: ImportRequest, folder: Directory, selection: Selection, mark: Text): Imported {
    const backup = backUp(request.root, mark);
    request.log(must(parseText(`backed up the store to ${backup}`)));
    const outcome = afterBackup(() => mergedInto(request.root, folder, request));
    if (outcome.kind === 'merged') {
        return { kind: 'imported', backup, report: { selection, rows: outcome.rows } };
    }
    return { kind: 'failed', why: must(parseText(`${outcome.why}; the store before the import is at ${backup}`)) };
}

function afterBackup(merge: () => MergedRows): MergedRows {
    try {
        return merge();
    } catch (error) {
        return { kind: 'failed', why: must(parseText(`${failureCauseOf(parseThrown(error))}; the merge may have committed`)) };
    }
}

function snapshot(request: ImportRequest, rehearsal: Directory): Directory {
    mkdirSync(rehearsal, { recursive: true });
    vacuumInto(databaseFile(request.root), databaseFile(rehearsal));
    return rehearsal;
}

function planned(request: ImportRequest, folder: Directory, selection: Selection, rehearsal: Directory): Imported {
    const outcome = mergedInto(rehearsal, folder, request);
    return outcome.kind === 'merged' ? { kind: 'planned', report: { selection, rows: outcome.rows } } : outcome;
}

export function importSessions(request: ImportRequest): Imported {
    if (!existsSync(request.source)) {
        return { kind: 'failed', why: must(parseText(`no store at ${request.source}`)) };
    }
    const mark = textOf(`${stampOf(request.now)}-${randomUUID().slice(0, 8)}`);
    const folder = must(parseDirectory(join(request.root, MERGE_FOLDER, `import-${mark}`)));
    const rehearsal = must(parseDirectory(join(request.root, MERGE_FOLDER, `import-${mark}-dry-run`)));
    try {
        const target = request.write === 'dry-run' ? snapshot(request, rehearsal) : request.root;
        const selection = extracted(request, folder, target);
        return request.write === 'dry-run' ? planned(request, folder, selection, rehearsal) : merged(request, folder, selection, mark);
    } catch (error) {
        return { kind: 'failed', why: must(parseText(failureCauseOf(parseThrown(error)))) };
    } finally {
        rmSync(folder, { recursive: true, force: true });
        rmSync(rehearsal, { recursive: true, force: true });
    }
}
