import type { SpawnOptions } from 'node:child_process';
import { textOf, type Directory } from '@stateforge-labs/session-ledger';
import type { LaunchLine } from '#src/host/install.mjs';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import type { Pid } from '#src/recap/domain/pid.ts';

const WAITER = 'while kill -0 "$1" 2>/dev/null; do sleep 0.2; done; shift; exec "$@"';

export interface WaiterSpawn {
    readonly line: LaunchLine;
    readonly options: SpawnOptions;
}

export const waiterSpawn = (successor: LaunchLine, daemon: Pid, stateFolder: Directory): WaiterSpawn => ({
    line: { command: fsPathOf('sh'), args: ['-c', WAITER, 'sh', String(daemon), successor.command, ...successor.args].map((arg) => textOf(arg)) },
    options: { cwd: stateFolder, detached: true, stdio: 'ignore' },
});
