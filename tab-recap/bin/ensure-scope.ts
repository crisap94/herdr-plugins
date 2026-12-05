import { writeSync } from 'node:fs';
import { instant, must, parseDirectory, textOf, type Directory, type Instant } from '@stateforge-labs/session-ledger';
import { NOT_SCOPED, scopedLine, type ScopedLine, type SpawnLine } from '#src/adapters/os/scope-spawn.ts';
import type { StarterEnv } from '#src/adapters/os/hosts-file.ts';
import type { SpawnOptions } from 'node:child_process';
import type { LaunchLine } from '#src/host/install.mjs';

export interface Spawned {
    readonly pid?: number | undefined;
    unref(): void;
}

export type ScopeLine = (line: SpawnLine, root: Directory, env: StarterEnv, now: Instant) => ScopedLine;

export const systemScope: ScopeLine = (line, root, env, now) => scopedLine(line, root, env, now);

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
}

export function spawnScoped(launch: DaemonLaunch): Spawned {
    const { deps, root } = launch;
    const scoped = deps.scope({ command: textOf(launch.line.command), args: launch.line.args.map((arg) => textOf(arg)) }, must(parseDirectory(root)), launch.env, instant(deps.now()));
    if (scoped.scoping === 'unscoped') {
        writeSync(launch.log, `${new Date(deps.now()).toISOString()} ${NOT_SCOPED}\n`);
    }
    return deps.spawn(scoped.line.command, scoped.line.args, {
        cwd: launch.plugin, detached: true, stdio: ['ignore', launch.log, launch.log], env: { ...launch.env, TAB_RECAP_STATE: root },
    });
}
