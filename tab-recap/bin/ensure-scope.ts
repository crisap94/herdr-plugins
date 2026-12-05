import { writeSync } from 'node:fs';
import { instant, must, parseDirectory, textOf } from '@stateforge-labs/session-ledger';
import { NOT_A_SERVICE, scopedLine, type ScopedLine, type Scoping, type ScopeRequest } from '#src/adapters/os/scope-spawn.ts';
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

export function spawnScoped(launch: DaemonLaunch): ScopedSpawn {
    const { deps, root } = launch;
    const env = { ...launch.env, TAB_RECAP_STATE: root };
    const scoped = deps.scope({
        line: { command: textOf(launch.line.command), args: launch.line.args }, root: must(parseDirectory(root)), env, now: instant(deps.now()), plugin: must(parseDirectory(launch.plugin)), log: textOf(launch.logPath),
    });
    if (scoped.scoping === 'unscoped') {
        writeSync(launch.log, `${new Date(deps.now()).toISOString()} ${NOT_A_SERVICE}\n`);
    }
    const child = deps.spawn(scoped.line.command, scoped.line.args, { cwd: launch.plugin, detached: true, stdio: ['ignore', launch.log, launch.log], env });
    return { child, scoping: scoped.scoping };
}
