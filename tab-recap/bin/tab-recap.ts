import { runCommand } from './run-command.ts';
import { systemDeps, systemIo } from './cli-ports.ts';
import { systemConfig } from '#src/daemon/config.ts';

export { runCommand, systemDeps, systemIo };

process.exitCode = await runCommand(process.argv.slice(2), process.env, systemIo, systemDeps, systemConfig());
