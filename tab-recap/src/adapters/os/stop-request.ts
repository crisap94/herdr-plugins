import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { textOf, type Directory } from '@stateforge-labs/session-ledger';
import { fsPathOf, type FsPath } from '#src/recap/domain/fs-path.ts';
import type { Pid } from '#src/recap/domain/pid.ts';
import { writeAtomically } from './atomic-file.ts';

export type StopAsk = 'asked' | 'unasked';

export const stopMarkerOf = (root: Directory): FsPath => fsPathOf(join(root, 'daemon.stopping'));

export function markStopping(root: Directory, pid: Pid): void {
    writeAtomically(stopMarkerOf(root), textOf(`${pid}\n`));
}

export function stopAskOf(root: Directory, pid: Pid): StopAsk {
    try {
        return Number(readFileSync(stopMarkerOf(root), 'utf8').trim()) === Number(pid) ? 'asked' : 'unasked';
    } catch {
        return 'unasked';
    }
}
