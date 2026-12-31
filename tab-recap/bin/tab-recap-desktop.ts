import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { MERGE_BLOCKED } from '#src/adapters/os/hosts-file.ts';
import { installOf } from '#src/host/install.mjs';
import { connect, desktopLocationsOf, locationsOf, readText, systemConnectIo } from './api/connect.ts';
import { pluginVersionOf } from './api/fallback.ts';
import { desktopRootsOf } from './desktop-roots.ts';
import { runEntry } from './entry.ts';
import type { EntryIo } from './entry.ts';

function desktopLocations(): ReturnType<typeof locationsOf> {
    const roots = desktopRootsOf(process.env, () => locationsOf(process.env, homedir()).stateDir);
    return desktopLocationsOf(roots, existsSync(join(roots.root, MERGE_BLOCKED)));
}

const io: EntryIo = {
    out: (line) => { console.log(line); },
    err: (line) => { console.error(line); },
    connect: () => connect(systemConnectIo(desktopLocations())),
    plugin: () => pluginVersionOf(installOf().root, readText),
    legacy: async (argv) => {
        const { DESKTOP_ROOTS } = await import('./desktop-env.ts');
        const [{ systemDeps, systemIo }, { runDesktopCommand }] = await Promise.all([import('./cli-ports.ts'), import('./run-desktop.ts')]);
        return runDesktopCommand(argv, { roots: DESKTOP_ROOTS, env: process.env, io: systemIo, deps: systemDeps });
    },
};

process.exitCode = await runEntry('desktop', process.argv.slice(2), io);
