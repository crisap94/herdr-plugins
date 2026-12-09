import { ensureDesktopDaemon } from '../desktop-daemon.ts';
import { desktopEnvOf, desktopRootsOf } from '../desktop-roots.ts';
import { launch } from '../cli-actions.ts';
import type { CliContext } from '../cli-ports.ts';
import type { Host } from './import-pause.ts';
import { importSessionsCommand } from './import-sessions.ts';

function restartOf(context: CliContext): (host: Host) => Promise<number> | number {
    const roots = desktopRootsOf(context.env, () => context.config.stateDirectory());
    return (host) => (host === 'desktop'
        ? ensureDesktopDaemon({ roots, env: desktopEnvOf(context.env, roots), io: context.io, deps: context.deps })
        : launch(context, 'quiet'));
}

export const importSessionsWired = (context: CliContext, argv: readonly string[]): Promise<number> => importSessionsCommand(argv, {
    root: context.config.stateDirectory(), kill: context.deps.kill, self: process.pid, sleep: context.deps.sleep, processes: context.deps.processes,
    restart: restartOf(context), say: (line) => { context.io.out(`tab-recap: ${line}`); }, out: context.io.out, err: context.io.err, now: () => Date.now(),
});
