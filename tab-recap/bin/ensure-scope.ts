import { writeSync } from 'node:fs';
import { instant, must, parseDirectory, textOf } from '@stateforge-labs/session-ledger';
import { NOT_A_SERVICE, SERVICE_DID_NOT_START, scopedLine, type ScopedLine, type Scoping, type ScopeRequest } from '#src/adapters/os/scope-spawn.ts';
import type { StarterEnv } from '#src/adapters/os/hosts-file.ts';
import type { SpawnOptions } from 'node:child_process';
import type { LaunchLine } from '#src/host/install.mjs';

export interface Spawned {
    readonly pid?: number | undefined;
    unref(): void;
}

export type ScopeLine = (request: ScopeRequest) => ScopedLine;

export const systemScope: ScopeLine = (request) => scopedLine(request);

export interface DaemonLaunch {
    readonly deps: {
        readonly spawn: (command: string, args: readonly string[], options: SpawnOptions) => Spawned;
        readonly scope: ScopeLine;
        readonly now: () => number;
    };
    readonly line: LaunchLine;
    readonly root: string;
    readonly env: StarterEnv;
    readonly plugin: string;
    readonly log: number;
    readonly logPath: string;
}

export interface ScopedSpawn {
    readonly child: Spawned;
    readonly scoping: Scoping;
}

const logLine = (launch: DaemonLaunch, text: string): void => {
    writeSync(launch.log, `${new Date(launch.deps.now()).toISOString()} ${text}\n`);
};

const daemonEnv = (launch: DaemonLaunch): StarterEnv => ({ ...launch.env, TAB_RECAP_STATE: launch.root });

function spawnLine(launch: DaemonLaunch, command: string, args: readonly string[]): Spawned {
    const child = launch.deps.spawn(command, args, { cwd: launch.plugin, detached: true, stdio: ['ignore', launch.log, launch.log], env: daemonEnv(launch) });
    child.unref();
    return child;
}

export function spawnScoped(launch: DaemonLaunch): ScopedSpawn {
    const { deps, root } = launch;
    const scoped = deps.scope({
        line: { command: textOf(launch.line.command), args: launch.line.args }, root: must(parseDirectory(root)), env: daemonEnv(launch), now: instant(deps.now()), plugin: must(parseDirectory(launch.plugin)), log: textOf(launch.logPath),
    });
    if (scoped.scoping === 'unscoped') {
        logLine(launch, NOT_A_SERVICE);
    }
    return { child: spawnLine(launch, scoped.line.command, scoped.line.args), scoping: scoped.scoping };
}

function spawnDirect(launch: DaemonLaunch): Spawned {
    logLine(launch, SERVICE_DID_NOT_START);
    return spawnLine(launch, textOf(launch.line.command), launch.line.args);
}

export async function servicePid(launch: DaemonLaunch, holder: () => Promise<{ readonly pid: number } | null>): Promise<number | undefined> {
    const held = await holder();
    if (held !== null) { return held.pid; }
    return spawnDirect(launch).pid;
}
