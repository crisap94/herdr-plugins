import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { textOf, type Duration, type Text } from '@stateforge-labs/session-ledger';
import type { Pid } from '#src/recap/domain/pid.ts';

export type Liveness = 'live' | 'dead';

export interface ProcessTable {
    alive(pid: Pid): Liveness;
    command(pid: Pid): Text | null;
}

export type CommandReader = (pid: Pid) => Text | null;

export interface SystemTableDeps {
    readonly proc: CommandReader;
    readonly ps: CommandReader;
}

export type CommandKind = 'daemon' | 'other';

export type Pause = (span: Duration) => void;

const PAUSE = new Int32Array(new SharedArrayBuffer(4));

export const blockingPause: Pause = (span) => {
    Atomics.wait(PAUSE, 0, 0, span);
};

export const procCommand: CommandReader = (pid) => {
    try {
        return textOf(readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' '));
    } catch {
        return null;
    }
};

export const psCommand: CommandReader = (pid) => {
    const ps = spawnSync('ps', ['-p', String(pid), '-o', 'args='], { encoding: 'utf8' });
    return ps.status === 0 ? textOf(ps.stdout) : null;
};

const running = (pid: Pid): Liveness => {
    try {
        process.kill(pid, 0);
        return 'live';
    } catch {
        return 'dead';
    }
};

export function systemProcessTable(deps: Partial<SystemTableDeps> = {}): ProcessTable {
    const proc = deps.proc ?? procCommand;
    const ps = deps.ps ?? psCommand;
    return { alive: running, command: (pid) => proc(pid) ?? ps(pid) };
}

export const SYSTEM_PROCESS_TABLE: ProcessTable = systemProcessTable();

export function commandKind(command: Text): CommandKind {
    return /daemon[\\/]launch(-desktop)?\.mjs|(^|[\\/\s])tab-recap launch daemon(\s|$)/.test(command) ? 'daemon' : 'other';
}

export function daemonLiveness(table: ProcessTable, pid: Pid): Liveness {
    return table.alive(pid) === 'live' && commandKind(table.command(pid) ?? textOf('')) === 'daemon' ? 'live' : 'dead';
}
