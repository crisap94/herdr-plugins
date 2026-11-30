import { chmodSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { failureCauseOf, must, parseDirectory, parseText, parseThrown, type Count, type Directory, type Instant, type Text } from '@stateforge-labs/session-ledger';
import { fsPathOf, type FsPath } from '#src/recap/domain/fs-path.ts';
import { parsePid, type Pid } from '#src/recap/domain/pid.ts';
import { databaseFile } from '../database.ts';
import { checkPoint, pointsIn, rollbackFolderOf, shaFileOf, shaOf, stampOf, type RollbackPointFile } from './rollback-point.ts';

export const DESKTOP_FOLDER = 'desktop';

const STORE_SUFFIXES = ['', '-wal', '-shm'];
const READ_ONLY = 0o444;
const WRITABLE = 0o644;
const MODE_BITS = 0o777;

export type Liveness = 'alive' | 'gone';

export type DaemonAlive = (pid: Pid) => Liveness;

export interface Restored {
    readonly store: FsPath;
    readonly version: Count;
    readonly takenAt: Instant;
    readonly setAside: Directory;
}

export type RolledBack =
    | { readonly kind: 'running'; readonly pid: Pid }
    | { readonly kind: 'nothing' }
    | { readonly kind: 'failed'; readonly why: Text }
    | { readonly kind: 'restored'; readonly restored: readonly Restored[] };

export function firstLinePid(file: FsPath): Pid | null {
    let text = '';
    try {
        text = readFileSync(file, 'utf8');
    } catch {
        return null;
    }
    const parsed = parsePid((text.split('\n')[0] ?? '').trim());
    return parsed.kind === 'ok' ? parsed.value : null;
}

const desktopOf = (root: Directory): Directory => must(parseDirectory(join(root, DESKTOP_FOLDER)));

const holdersOf = (root: Directory): readonly FsPath[] => [join(root, 'daemon.lock'), join(root, 'daemon.pid'), join(desktopOf(root), 'daemon.pid')].map(fsPathOf);

function runningDaemon(root: Directory, alive: DaemonAlive): Pid | null {
    for (const file of holdersOf(root)) {
        const pid = firstLinePid(file);
        if (pid !== null && alive(pid) === 'alive') {
            return pid;
        }
    }
    return null;
}

function newestGoodPoint(dir: Directory): RollbackPointFile | null {
    const [newest] = pointsIn(dir);
    return newest !== undefined && checkPoint(newest) === 'matches' ? newest : null;
}

function putBack(store: FsPath, aside: Directory): void {
    for (const suffix of STORE_SUFFIXES) {
        const moved = join(aside, `tab-recap.db${suffix}`);
        if (existsSync(moved)) {
            renameSync(moved, `${store}${suffix}`);
        }
    }
}

function placeCopy(store: FsPath, point: RollbackPointFile): void {
    const expected = readFileSync(shaFileOf(point.path), 'utf8').trim();
    copyFileSync(point.path, store, constants.COPYFILE_EXCL);
    if (shaOf(store) !== expected) {
        throw new Error(`the restored copy of ${point.path} does not match its sha256`);
    }
}

function restoreIn(dir: Directory, point: RollbackPointFile, now: Instant): Restored {
    const store = databaseFile(dir);
    const setAside = must(parseDirectory(join(rollbackFolderOf(dir), `set-aside-${stampOf(now)}`)));
    mkdirSync(setAside);
    let placing = false;
    try {
        for (const suffix of STORE_SUFFIXES) {
            if (existsSync(`${store}${suffix}`)) {
                renameSync(`${store}${suffix}`, join(setAside, `tab-recap.db${suffix}`));
            }
        }
        placing = true;
        placeCopy(store, point);
    } catch (error) {
        if (placing) {
            rmSync(store, { force: true });
        }
        putBack(store, setAside);
        rmdirSync(setAside);
        throw error;
    }
    return { store, version: point.version, takenAt: point.takenAt, setAside };
}

function undo(restored: Restored): void {
    rmSync(restored.store, { force: true });
    putBack(restored.store, restored.setAside);
    rmdirSync(restored.setAside);
}

function restoreBoth(root: Directory, point: RollbackPointFile, now: Instant): readonly Restored[] {
    const first = restoreIn(root, point, now);
    const desktopPoint = newestGoodPoint(desktopOf(root));
    if (desktopPoint === null) {
        return [first];
    }
    try {
        return [first, restoreIn(desktopOf(root), desktopPoint, now)];
    } catch (error) {
        undo(first);
        throw error;
    }
}

function reopenDesktop(root: Directory, alive: DaemonAlive): void {
    const desktop = desktopOf(root);
    const store = databaseFile(desktop);
    if (existsSync(store) && (statSync(store).mode & MODE_BITS) === READ_ONLY) {
        chmodSync(store, WRITABLE);
    }
    rmSync(join(desktop, 'disabled'), { force: true });
    const desktopPid = fsPathOf(join(desktop, 'daemon.pid'));
    const named = firstLinePid(desktopPid);
    if (named !== null && alive(named) === 'gone') {
        rmSync(desktopPid, { force: true });
    }
    const lock = fsPathOf(join(root, 'daemon.lock'));
    const holder = firstLinePid(lock);
    if (holder === null || alive(holder) === 'gone') {
        rmSync(lock, { force: true });
    }
}

export function rollBack(root: Directory, alive: DaemonAlive, now: Instant): RolledBack {
    const pid = runningDaemon(root, alive);
    if (pid !== null) {
        return { kind: 'running', pid };
    }
    const point = newestGoodPoint(root);
    if (point === null) {
        return { kind: 'nothing' };
    }
    try {
        const restored = restoreBoth(root, point, now);
        reopenDesktop(root, alive);
        return { kind: 'restored', restored };
    } catch (error) {
        return { kind: 'failed', why: must(parseText(failureCauseOf(parseThrown(error)))) };
    }
}
