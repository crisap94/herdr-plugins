import { systemDeps, systemIo } from './cli-ports.ts';
import { DESKTOP_ROOTS } from './desktop-env.ts';
import { runDesktopCommand } from './run-desktop.ts';

export { runDesktopCommand };

process.exitCode = await runDesktopCommand(process.argv.slice(2), { roots: DESKTOP_ROOTS, env: process.env, io: systemIo, deps: systemDeps });
