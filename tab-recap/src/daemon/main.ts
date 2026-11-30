import { runDaemon } from './run-daemon.ts';
import { systemDeps } from './system-deps.ts';

process.exitCode = await runDaemon(systemDeps());
