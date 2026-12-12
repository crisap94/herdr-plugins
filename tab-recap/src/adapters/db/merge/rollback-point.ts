import { createHash } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { sql } from 'drizzle-orm';
import { connect, connectReadOnly } from '@stateforge-labs/session-ledger-sqlite/unstable/connection.ts';
import { latestVersion, versionOf } from '@stateforge-labs/session-ledger-sqlite/unstable/migrate.ts';
import { countOf, failureCauseOf, instant, must, parseText, parseThrown, type Count, type Directory, type Instant, type Text } from '@stateforge-labs/session-ledger';
import { fsPathOf, type FsPath } from '#src/recap/domain/fs-path.ts';
import { databaseFile } from '../database.ts';
import { ormOf } from '../orm.ts';
import { MIGRATIONS } from '../schema/index.ts';
import { pointsIn, rollbackFolderOf, type RollbackPointFile } from '#src/adapters/os/rollback-points.ts';

export { ROLLBACK_FOLDER, pointsIn, rollbackFolderOf, type RollbackPointFile } from '#src/adapters/os/rollback-points.ts';

export const KEEP_POINTS = 3;

export type PointCheck = 'matches' | 'differs';

export type RollbackPoint =
    | { readonly kind: 'taken'; readonly point: RollbackPointFile }
    | { readonly kind: 'not-needed' }
    | { readonly kind: 'failed'; readonly why: Text };

const STAMP_STEP_MS = 1_000;

export function stampOf(at: Instant): Text {
    return must(parseText(new Date(at).toISOString().replace(/\.\d{3}Z$/, 'Z').replaceAll(/[-:]/g, '')));
}

export const shaOf = (path: FsPath): Text => must(parseText(createHash('sha256').update(readFileSync(path)).digest('hex')));

export const shaFileOf = (point: FsPath): FsPath => fsPathOf(`${point}.sha256`);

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
