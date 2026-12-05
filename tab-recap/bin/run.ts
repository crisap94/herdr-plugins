import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isatty } from 'node:tty';
import { pathToFileURL } from 'node:url';
import { LAUNCHERS, type LaunchKind } from '#src/host/install.mjs';
import { LAUNCH_WORD, usageLine, USAGE_CODE } from './dispatch.ts';
import { BINARY, STAMP, watchedOf } from './inputs.ts';

export const FROM_SOURCE = 'TAB_RECAP_FROM_SOURCE';
const VERSION = /^version = "([^"]*)"/m;
const COMMAND_LAUNCHER = join('bin', 'tab-recap.mjs');

export interface Exit {
    readonly code: number | null;
    readonly signal: NodeJS.Signals | null;
}

export interface RunPorts {
    readonly spawn: (command: string, args: readonly string[]) => Promise<Exit>;
    readonly load: (entry: string) => Promise<unknown>;
    readonly args: (rest: readonly string[]) => void;
    readonly err: (line: string) => void;
}

export function freshBinary(root: string, env: Readonly<Record<string, string | undefined>>): string | null {
    if ((env[FROM_SOURCE] ?? '') !== '') {
        return null;
    }
    const binary = join(root, BINARY);
    try {
        accessSync(binary, constants.X_OK);
        const stamped = readFileSync(join(root, STAMP), 'utf8').split('\n')[0];
        const version = VERSION.exec(readFileSync(join(root, 'herdr-plugin.toml'), 'utf8'))?.[1];
        const built = statSync(binary).mtimeMs;
        return version !== undefined && stamped === `version=${version}` && !watchedOf(root).some((path) => statSync(path).mtimeMs > built) ? binary : null;
    } catch {
        return null;
    }
}

const isKind = (word: string | undefined): word is LaunchKind => word !== undefined && Object.hasOwn(LAUNCHERS, word);

export async function run(argv: readonly string[], root: string, env: Readonly<Record<string, string | undefined>>, ports: RunPorts): Promise<Exit | null> {
    const binary = freshBinary(root, env);
    if (binary !== null) {
        return ports.spawn(binary, argv);
    }
    const [first, kind, ...rest] = argv;
    if (first !== LAUNCH_WORD) {
        ports.args(argv);
        await ports.load(join(root, COMMAND_LAUNCHER));
        return null;
    }
    if (!isKind(kind)) {
        ports.err(usageLine(Object.keys(LAUNCHERS)));
        return { code: USAGE_CODE, signal: null };
    }
    ports.args(rest);
    await ports.load(join(root, LAUNCHERS[kind]));
    return null;
}

function spawnInheriting(command: string, args: readonly string[]): Promise<Exit> {
    const child = Bun.spawn([command, ...args], { stdio: ['inherit', 'inherit', 'inherit'], env: process.env });
    const terminal = isatty(0);
    const forwarded: readonly NodeJS.Signals[] = terminal ? ['SIGTERM', 'SIGHUP'] : ['SIGTERM', 'SIGHUP', 'SIGINT'];
    for (const signal of forwarded) {
        process.on(signal, () => { child.kill(signal); });
    }
    if (terminal) {
        process.on('SIGINT', () => undefined);
    }
    return child.exited.then((code) => ({ code, signal: child.signalCode }));
}

const SYSTEM: RunPorts = {
    spawn: spawnInheriting,
    load: (entry) => import(pathToFileURL(entry).href),
    args: (rest) => { process.argv.splice(2, process.argv.length - 2, ...rest); },
    err: (line) => { console.error(line); },
};

if (import.meta.main) {
    const exit = await run(process.argv.slice(2), join(import.meta.dirname, '..'), process.env, SYSTEM);
    if (exit !== null && exit.signal !== null) {
        process.removeAllListeners(exit.signal);
        process.kill(process.pid, exit.signal);
    } else if (exit !== null) {
        process.exitCode = exit.code ?? 1;
    }
}
