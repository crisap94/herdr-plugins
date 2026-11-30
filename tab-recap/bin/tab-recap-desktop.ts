import { systemIo } from './cli-ports.ts';
import { runDesktopCommand } from './run-desktop.ts';

export { runDesktopCommand };

process.exitCode = await runDesktopCommand(process.argv.slice(2), systemIo);
