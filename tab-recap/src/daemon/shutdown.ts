import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { textOf, type Directory } from '@stateforge-labs/session-ledger';
import { handOverLine, installOf, launcherOf, runtimeOf, type LaunchLine } from '#src/host/install.mjs';
import { HerdrActiveInstalls } from '#src/adapters/herdr/active-install.ts';
import { codeVersion } from '#src/adapters/os/plugin-version.ts';
import { markStopping } from '#src/adapters/os/stop-request.ts';
import type { ActiveInstalls } from '#src/ports/active-install.ts';
import { fsPathOf, type FsPath } from '#src/recap/domain/fs-path.ts';
import { NO, YES, type Flag } from '#src/recap/domain/gui-tab-parts.ts';
import type { Pid } from '#src/recap/domain/pid.ts';
import { parseMessage, parseVersion, type Processes } from './slots.ts';
import { successorOf, type Successor } from './view/roll.ts';
import type { ColumnPanes } from '#src/ports/columns.ts';
import { isUnknown } from '@stateforge-labs/session-ledger';
import { saying } from '#src/recap/domain/saying.ts';
import { duration, type Duration } from '@stateforge-labs/session-ledger';
import { withinBy } from './bounded.ts';
import { parseLine, type Line } from './slots.ts';

export const SHUTDOWN_MS = 15_000;

export interface StoppableInformer {
    stop(): void;
}

export async function shutDownWithin(columns: Pick<ColumnPanes, 'closeEvery'>, informer: StoppableInformer, log: (line: Line) => void, limit: Duration = duration(SHUTDOWN_MS)): Promise<void> {
    log(parseLine('stopping: closing every column'));
    informer.stop();
    const result = await withinBy(columns.closeEvery(), limit, null);
    if (result === null) {
        log(parseLine(`stopping: closing the columns took more than ${limit / 1000} s; leaving`));
    } else if (isUnknown(result)) {
        log(parseLine(`stopping: could not close the columns (${saying(result.why)})`));
    } else {
        log(parseLine(`stopping: closed ${result.closed} column${result.closed === 1 ? '' : 's'}${result.failed > 0 ? `, ${result.failed} could not be closed` : ''}`));
    }
}

export const EITHER_HOST_FLAG = '--either-host';

const WAITER = 'while kill -0 "$1" 2>/dev/null; do sleep 0.2; done; shift; exec "$@"';
const ENSURE_SCRIPT = join('bin', 'ensure-daemon.ts');

export interface OsCalls {
    readonly spawn: (line: LaunchLine, failed: (error: Error) => void) => void;
    readonly terminate: (pid: Pid) => void;
}

const SYSTEM_CALLS: OsCalls = {
    spawn: (line, failed): void => {
        const child = spawn(line.command, [...line.args], { detached: true, stdio: 'ignore' });
        child.on('error', failed);
        child.unref();
    },
    terminate: (pid): void => {
        process.kill(pid, 'SIGTERM');
    },
};

const SEAM: { calls: OsCalls } = { calls: SYSTEM_CALLS };

export function useOsCalls(calls: OsCalls | null): void {
    SEAM.calls = calls ?? SYSTEM_CALLS;
}

const namesFlag = (script: FsPath): Flag => {
    try {
        return readFileSync(script, 'utf8').includes(EITHER_HOST_FLAG) ? YES : NO;
    } catch {
        return NO;
    }
};

export function successorLine(launcher: FsPath): LaunchLine {
    const script = join(dirname(dirname(launcher)), ENSURE_SCRIPT);
    return namesFlag(fsPathOf(script)) === YES ? { command: runtimeOf(installOf()), args: [textOf(script), textOf(EITHER_HOST_FLAG)] } : handOverLine(launcher, 'ensure');
}

export function systemProcesses(root: Directory, self: Pid): Processes {
    return {
        spawnDetached: (launcher, failed): void => {
            const line = successorLine(launcher);
            const waiter = [textOf('-c'), textOf(WAITER), textOf('sh'), textOf(String(self)), textOf(line.command), ...line.args];
            SEAM.calls.spawn({ command: fsPathOf('sh'), args: waiter }, (error): void => { failed(parseMessage(error)); });
        },
        terminateSelf: (): void => {
            markStopping(root, self);
            SEAM.calls.terminate(self);
        },
    };
}

const localSuccessor = (): Successor => {
    const version = codeVersion();
    return { version: version === null ? null : parseVersion(version), launcher: launcherOf(installOf()) };
};

export async function successorLauncher(installs: ActiveInstalls = new HerdrActiveInstalls()): Promise<FsPath> {
    try {
        return (await successorOf({ active: () => installs.active(), local: localSuccessor })).launcher;
    } catch {
        return localSuccessor().launcher;
    }
}
