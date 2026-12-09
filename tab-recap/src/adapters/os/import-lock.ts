import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Pid } from '#src/recap/domain/pid.ts';
import { fsPathOf, type FsPath } from '#src/recap/domain/fs-path.ts';
import { DaemonLock, type LockAnswer } from './daemon-lock.ts';
import type { ProcessTable } from './process-table.ts';

export const IMPORT_LOCK_FOLDER = 'import';

export interface LockOwner {
    readonly pid: Pid;
    readonly processes: ProcessTable;
}

const lockIn = (folder: FsPath, owner: LockOwner): DaemonLock => new DaemonLock(folder, { table: owner.processes, alive: (pid) => owner.processes.alive(pid) });

export const takeLock = (folder: FsPath, owner: LockOwner): LockAnswer => lockIn(folder, owner).acquire(owner.pid, null);

export function releaseLock(folder: FsPath, owner: LockOwner): void {
    lockIn(folder, owner).release(owner.pid);
}

const importFolderOf = (root: FsPath): FsPath => fsPathOf(join(root, IMPORT_LOCK_FOLDER));

export function claimImport(root: FsPath, owner: LockOwner): LockAnswer {
    mkdirSync(importFolderOf(root), { recursive: true });
    return takeLock(importFolderOf(root), owner);
}

export function releaseImport(root: FsPath, owner: LockOwner): void {
    releaseLock(importFolderOf(root), owner);
}
