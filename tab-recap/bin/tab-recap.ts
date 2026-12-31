import { homedir } from 'node:os';
import { installOf } from '#src/host/install.mjs';
import { connect, locationsOf, readText, systemConnectIo } from './api/connect.ts';
import { pluginVersionOf } from './api/fallback.ts';
import { runEntry } from './entry.ts';
import type { EntryIo } from './entry.ts';

const io: EntryIo = {
    out: (line) => { console.log(line); },
    err: (line) => { console.error(line); },
    connect: () => connect(systemConnectIo(locationsOf(process.env, homedir()))),
    plugin: () => pluginVersionOf(installOf().root, readText),
    legacy: async (argv) => {
        const [{ runCommand }, { systemDeps, systemIo }, { systemConfig }] = await Promise.all([import('./run-command.ts'), import('./cli-ports.ts'), import('#src/daemon/config.ts')]);
        return runCommand(argv, process.env, systemIo, systemDeps, systemConfig());
    },
};

process.exitCode = await runEntry('terminal', process.argv.slice(2), io);
