import type { SpawnOptions } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { textOf } from '@stateforge-labs/session-ledger';
import type { LaunchLine } from '#src/host/install.mjs';
import { fsPathOf, type FsPath } from '#src/recap/domain/fs-path.ts';
import type { Pid } from '#src/recap/domain/pid.ts';

const WAITER = 'while kill -0 "$1" 2>/dev/null; do sleep 0.2; done; shift; exec "$@"';

export interface WaiterSpawn {
    readonly line: LaunchLine;
    readonly options: SpawnOptions;
}

export type HandOver = (launcher: FsPath) => LaunchLine;

export const waiterSpawn = (handOver: HandOver, daemon: Pid, given: FsPath): WaiterSpawn => {
    const launcher = fsPathOf(resolve(given));
    const successor = handOver(launcher);
    return {
        line: { command: fsPathOf('sh'), args: ['-c', WAITER, 'sh', String(daemon), successor.command, ...successor.args].map((arg) => textOf(arg)) },
        options: { cwd: dirname(dirname(launcher)), detached: true, stdio: 'ignore' },
    };
};
