import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const COMPILED_URL = 'file:///$bunfs/';
const RUN_SCRIPT = join('bin', 'run');
const RUNTIME_VARIABLE = 'TAB_RECAP_BUN';
const COMMAND_LAUNCHER = join('bin', 'tab-recap.mjs');

export const LAUNCHERS = {
    daemon: join('src', 'daemon', 'launch.mjs'),
    column: join('src', 'pane', 'launch.mjs'),
    setup: join('src', 'setup', 'launch.mjs'),
    compact: join('src', 'compact', 'launch.mjs'),
};

export function installOf(running = {}) {
    const url = running.url ?? import.meta.url;
    const execPath = running.execPath ?? process.execPath;
    if (url.startsWith(COMPILED_URL)) {
        return { mode: 'compiled', root: dirname(dirname(execPath)), execPath };
    }
    return { mode: 'source', root: running.root ?? dirname(dirname(dirname(fileURLToPath(import.meta.url)))), execPath };
}

export function ownLine(install, kind, args = []) {
    if (install.mode === 'compiled') {
        const known = kind === 'daemon' ? [join(install.root, LAUNCHERS.daemon)] : [];
        return { command: install.execPath, args: kind === 'command' ? [...args] : ['launch', kind, ...known, ...args] };
    }
    const launcher = kind === 'command' ? COMMAND_LAUNCHER : LAUNCHERS[kind];
    return { command: install.execPath, args: [join(install.root, launcher), ...args] };
}

export function runLine(root, kind, args = []) {
    return { command: '/bin/sh', args: [join(fileURLToPath(root), RUN_SCRIPT), ...(kind === 'command' ? [] : ['launch', kind]), ...args] };
}

export function runtimeOf(install) {
    return install.mode === 'source' ? install.execPath : 'bun';
}

export function runtimeEnv(install) {
    return install.mode === 'source' ? { [RUNTIME_VARIABLE]: install.execPath } : {};
}

export function handOverLine(launcher, word, present = existsSync, install = installOf()) {
    const run = join(dirname(dirname(launcher)), RUN_SCRIPT);
    return present(run) ? { command: '/bin/sh', args: [run, word] } : { command: runtimeOf(install), args: [launcher, word] };
}

export function launcherOf(install) {
    return join(install.root, COMMAND_LAUNCHER);
}
