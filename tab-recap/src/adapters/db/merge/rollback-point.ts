import { createHash } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { sql } from 'drizzle-orm';
import { connect, connectReadOnly } from '@stateforge-labs/session-ledger-sqlite/unstable/connection.ts';
import { latestVersion, versionOf } from '@stateforge-labs/session-ledger-sqlite/unstable/migrate.ts';
import { countOf, failureCauseOf, instant, must, parseDirectory, parseText, parseThrown, type Count, type Directory, type Instant, type Text } from '@stateforge-labs/session-ledger';
import { fsPathOf, type FsPath } from '#src/recap/domain/fs-path.ts';
import { databaseFile } from '../database.ts';
import { ormOf } from '../orm.ts';
import { MIGRATIONS } from '../schema/index.ts';

export const ROLLBACK_FOLDER = 'rollback';
export const KEEP_POINTS = 3;

const STAMP = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/;

type Ordering = -1 | 0 | 1;

export type PointCheck = 'matches' | 'differs';

export interface RollbackPointFile {
    readonly path: FsPath;
    readonly version: Count;
    readonly takenAt: Instant;
}

export type RollbackPoint =
    | { readonly kind: 'taken'; readonly point: RollbackPointFile }
    | { readonly kind: 'not-needed' }
    | { readonly kind: 'failed'; readonly why: Text };

const STAMP_STEP_MS = 1_000;

export function stampOf(at: Instant): Text {
    return must(parseText(new Date(at).toISOString().replace(/\.\d{3}Z$/, 'Z').replaceAll(/[-:]/g, '')));
}

const instantOfStamp = (stamp: Text): Instant | null => {
    const iso = stamp.replace(STAMP, '$1-$2-$3T$4:$5:$6Z');
    const at = Date.parse(iso);
    return iso === stamp || Number.isNaN(at) ? null : instant(at);
};

const newestFirst = (a: RollbackPointFile, b: RollbackPointFile): Ordering => {
    if (a.takenAt === b.takenAt) {
        return 0;
    }
    return a.takenAt > b.takenAt ? -1 : 1;
};

export const rollbackFolderOf = (root: Directory): Directory => must(parseDirectory(join(root, ROLLBACK_FOLDER)));

export const shaOf = (path: FsPath): Text => must(parseText(createHash('sha256').update(readFileSync(path)).digest('hex')));

export const shaFileOf = (point: FsPath): FsPath => fsPathOf(`${point}.sha256`);

function pointOf(folder: Directory, store: Text, name: Text): RollbackPointFile | null {
    const match = /^\.v(\d+)\.(\d{8}T\d{6}Z)$/.exec(name.slice(store.length));
    const stamp = match?.[2];
    if (!name.startsWith(store) || match === null || stamp === undefined) {
        return null;
    }
    const takenAt = instantOfStamp(must(parseText(stamp)));
    return takenAt === null ? null : { path: fsPathOf(join(folder, name)), version: countOf(Number(match[1])), takenAt };
}

export function pointsIn(root: Directory): readonly RollbackPointFile[] {
    const folder = rollbackFolderOf(root);
    const store = must(parseText(basename(databaseFile(root))));
    let names: readonly Text[] = [];
    try {
        names = readdirSync(folder).flatMap((name) => (name === '' ? [] : [must(parseText(name))]));
    } catch {
        return [];
    }
    return names.flatMap((name) => pointOf(folder, store, name) ?? []).toSorted(newestFirst);
}

export function checkPoint(point: RollbackPointFile): PointCheck {
    try {
        return readFileSync(shaFileOf(point.path), 'utf8').trim() === shaOf(point.path) ? 'matches' : 'differs';
    } catch {
        return 'differs';
    }
}

function storeVersion(file: FsPath): Count {
    const db = connectReadOnly(file);
    try {
        return countOf(versionOf(db));
    } finally {
        db.close();
    }
}

function copyInto(file: FsPath, aside: FsPath): void {
    const source = connect(file);
    try {
        ormOf(source).run(sql`VACUUM INTO ${aside}`);
    } finally {
        source.close();
    }
    const copy = connect(aside);
    try {
        copy.exec('PRAGMA journal_mode = WAL');
    } finally {
        copy.close();
    }
    const handle = openSync(aside, 'r+');
    try {
        fsyncSync(handle);
    } finally {
        closeSync(handle);
    }
}

function prune(root: Directory): void {
    for (const old of pointsIn(root).slice(KEEP_POINTS)) {
        rmSync(old.path, { force: true });
        rmSync(shaFileOf(old.path), { force: true });
    }
}

type FreePoint = { readonly path: FsPath; readonly takenAt: Instant };

function freePointPath(stem: FsPath, now: Instant): FreePoint {
    const pathAt = (at: Instant): FsPath => fsPathOf(`${stem}.${stampOf(at)}`);
    let takenAt = now;
    while (existsSync(pathAt(takenAt)) || existsSync(shaFileOf(pathAt(takenAt)))) {
        takenAt = instant(takenAt + STAMP_STEP_MS);
    }
    return { path: pathAt(takenAt), takenAt };
}

export function takeRollbackPoint(root: Directory, now: Instant = instant(Date.now())): RollbackPoint {
    const file = databaseFile(root);
    if (!existsSync(file)) {
        return { kind: 'not-needed' };
    }
    let aside: FsPath | null = null;
    try {
        const version = storeVersion(file);
        if (version <= 0 || version >= latestVersion(MIGRATIONS)) {
            return { kind: 'not-needed' };
        }
        const folder = rollbackFolderOf(root);
        mkdirSync(folder, { recursive: true });
        const { path, takenAt } = freePointPath(fsPathOf(join(folder, `${basename(file)}.v${version}`)), now);
        aside = fsPathOf(`${path}.tmp`);
        rmSync(aside, { force: true });
        copyInto(file, aside);
        linkSync(aside, path);
        rmSync(aside, { force: true });
        aside = null;
        writeFileSync(shaFileOf(path), `${shaOf(path)}\n`);
        prune(root);
        return { kind: 'taken', point: { path, version, takenAt } };
    } catch (error) {
        if (aside !== null) {
            rmSync(aside, { force: true });
        }
        return { kind: 'failed', why: must(parseText(failureCauseOf(parseThrown(error)))) };
    }
}
