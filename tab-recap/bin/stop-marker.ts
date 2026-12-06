import { readFileSync, rmSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { parsePid } from '#src/recap/domain/pid.ts';
import { textOf } from '@stateforge-labs/session-ledger';
import { markStopping as markStoppingAt, stopMarkerOf } from '#src/adapters/os/stop-request.ts';
import { must, parseDirectory } from '@stateforge-labs/session-ledger';
import { commandKind, daemonLiveness, SYSTEM_PROCESS_TABLE } from '#src/adapters/os/process-table.ts';

export const STOP_WAIT_MS = 30_000;
export const STOP_POLL_MS = 250;

export type Alive = (pid: number) => boolean;

export function isDaemonCommand(command: string): boolean {
    return commandKind(textOf(command)) === 'daemon';
}

export const commandOf = (pid: number): string => {
    const parsed = parsePid(pid);
    return parsed.kind === 'ok' ? SYSTEM_PROCESS_TABLE.command(parsed.value) ?? '' : '';
};

export const processAlive: Alive = (pid) => {
    const parsed = parsePid(pid);
    return parsed.kind === 'ok' && daemonLiveness(SYSTEM_PROCESS_TABLE, parsed.value) === 'live';
};

export function markStopping(root: string, pid: number): void {
    markStoppingAt(must(parseDirectory(root)), must(parsePid(pid)));
}

const markerOf = (root: string): string => stopMarkerOf(must(parseDirectory(root)));

export function stoppingPid(root: string, alive: Alive): number | null {
    let pid = 0;
    try { pid = Number(readFileSync(markerOf(root), 'utf8').trim()); } catch { return null; }
    if (!Number.isInteger(pid) || pid <= 0) {
        return null;
    }
    if (alive(pid)) {
        return pid;
    }
    rmSync(markerOf(root), { force: true });
    return null;
}

export async function stillStopping(root: string, alive: Alive = processAlive, sleep: (ms: number) => Promise<unknown> = delay, now: () => number = Date.now): Promise<boolean> {
    const started = now();
    for (;;) {
        if (stoppingPid(root, alive) === null) {
            return false;
        }
        if (now() - started >= STOP_WAIT_MS) {
            return true;
        }
        await sleep(STOP_POLL_MS);
    }
}
