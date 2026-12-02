import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FakeHerdr } from '@stateforge-labs/herdr-sdk/test-kit';
import { must } from '@stateforge-labs/session-ledger';
import type { EnsureDeps } from '../../../bin/ensure-daemon.ts';
import type { CliIo } from '../../../bin/cli-ports.ts';
import { daemonHarness, type Adopted, type Env, type HarnessOptions, type Ran, type Waiting } from '#test/support/daemon-harness.ts';
import { parsePid } from '#src/recap/domain/pid.ts';
import { processRow } from '#test/support/fake-process-table.ts';

const FAKE_MODEL = join(import.meta.dirname, 'fake-model.sh');
const WITHIN = 10_000;
const QUIET_IO: CliIo = { out: () => undefined, err: () => undefined };
const EVERY = 25;
const FIRST_OTHER_PID = 4_300_000;

export type { Adopted, Ending, Ran, Waiting } from '#test/support/daemon-harness.ts';

export interface Pidfile {
    readonly pid: number | null;
    readonly version: string | null;
    readonly disabled: boolean;
}

export interface Child {
    readonly pid: number;
    readonly exited: Promise<number>;
}

export interface DaemonWorld {
    readonly herdr: FakeHerdr;
    readonly stateDir: string;
    readonly home: string;
    readonly configDir: string;
    readonly env: Readonly<Record<string, string>>;
    command(...args: readonly string[]): Promise<Ran>;
    desktop(argv: readonly string[], over?: Env): Promise<Ran>;
    envOf(pid: number): Env | undefined;
    adopt(command: string, stopMs: number | null): Adopted;
    ensureDeps(): Partial<EnsureDeps>;
    daemonsIn(state: string): readonly number[];
    daemon(): Child;
    awaitLog(pattern: RegExp, waiting?: Waiting): Promise<{ readonly line: string; readonly cursor: number }>;
    log(): string;
    pidfile(): Pidfile;
    awaitGone(pid: number, waiting?: Waiting): Promise<void>;
    stop(): Promise<Ran>;
    alive(pid: number): boolean;
    signal(pid: number, signal: NodeJS.Signals): void;
    advance(ms: number): Promise<void>;
    fakeProcess(command: string): number;
    now(): number;
    close(): Promise<void>;
}

const nap = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

type Step = () => Promise<void>;

async function until<T>(probe: () => T | undefined | Promise<T | undefined>, within: number, describe: () => string, step: Step = () => nap(EVERY)): Promise<T> {
    const deadline = Date.now() + within;
    let seen: T | undefined;
    while (Date.now() < deadline) {
        seen = await probe();
        if (seen !== undefined) {
            return seen;
        }
        await step();
    }
    throw new Error(`timed out after ${within} ms: ${describe()}`);
}

const readText = (path: string): string => { try { return readFileSync(path, 'utf8'); } catch { return ''; } };

export interface WorldOptions {
    readonly env?: Readonly<Record<string, string>>;
    readonly runtime?: HarnessOptions['runtime'];
    readonly paced?: boolean;
}

type Awaiter = DaemonWorld['awaitLog'];

function logAwaiter(log: () => string, step?: Step): Awaiter {
    return (pattern, waiting = {}) => {
        const from = waiting.after ?? 0;
        return until(() => {
            const text = log();
            const found = pattern.exec(text.slice(from));
            return found === null ? undefined : { line: found[0], cursor: from + found.index + found[0].length };
        }, waiting.within ?? WITHIN, () => `no log line matched ${pattern}; the log ends: ${log().slice(-400)}`, step);
    };
}

function pidfileAt(stateDir: string): Pidfile {
    const named = Number(readText(join(stateDir, 'daemon.pid')).trim());
    const version = readText(join(stateDir, 'daemon.version')).trim();
    return { pid: Number.isInteger(named) && named > 0 ? named : null, version: version === '' ? null : version, disabled: existsSync(join(stateDir, 'disabled')) };
}

function pacer(lag: () => number, step: (ms: number) => Promise<void>): () => void {
    const state = { busy: false };
    const ticker = setInterval(() => {
        const behind = lag();
        if (!state.busy && behind > 0) {
            state.busy = true;
            void step(behind).finally(() => { state.busy = false; });
        }
    }, EVERY);
    return () => { clearInterval(ticker); };
}

async function inProcessWorld(options: WorldOptions): Promise<DaemonWorld> {
    const harness = await daemonHarness({ env: { TAB_RECAP_BACKEND: 'custom', TAB_RECAP_SESSION_SCOPES: 'off', TAB_RECAP_CUSTOM_CMD: FAKE_MODEL, ...options.env }, ...(options.runtime === undefined ? {} : { runtime: options.runtime }) });
    const { stateDir } = harness;
    const advance = (ms: number): Promise<void> => harness.advance(ms);
    const paced = options.paced === true;
    const step = (): Promise<void> => (paced ? nap(EVERY) : advance(EVERY));
    const unpace = paced ? pacer(() => Date.now() - Number(harness.time.clock.now()), advance) : (): void => undefined;
    const others = { next: FIRST_OTHER_PID };
    const fakeProcess = (command: string): number => {
        others.next += 1;
        harness.processes.put(processRow(others.next, command));
        return others.next;
    };
    const log = (): string => readText(join(stateDir, 'daemon.log'));
    const alive = (pid: number): boolean => harness.processes.alive(must(parsePid(pid))) === 'live';
    const awaitGone = async (pid: number, waiting: Waiting = {}): Promise<void> => {
        await until(() => (alive(pid) ? undefined : true), waiting.within ?? WITHIN, () => `pid ${pid} is still running; the log ends: ${log().slice(-400)}`, step);
    };
    const pidfile = (): Pidfile => pidfileAt(stateDir);
    const daemon = (): Child => { const running = harness.start(); return { pid: running.pid, exited: running.stopped.then(Number) }; };
    const stop = async (): Promise<Ran> => {
        const before = pidfile().pid;
        const ran = await harness.command('stop');
        if (before !== null) {
            await awaitGone(before);
        }
        return ran;
    };
    return { herdr: harness.herdr, stateDir, home: harness.home, configDir: harness.env['HERDR_PLUGIN_CONFIG_DIR'] ?? join(harness.root, 'config'), env: harness.env, command: (...args) => harness.command(...args), desktop: (argv, over) => harness.desktop(argv, over), envOf: (pid) => harness.envOf(must(parsePid(pid))), adopt: (command, stopMs) => harness.adopt(command, stopMs), ensureDeps: () => harness.ensureDeps(QUIET_IO), daemonsIn: (state) => harness.live().filter((pid) => harness.envOf(pid)?.['TAB_RECAP_STATE'] === state).map(Number), daemon, awaitLog: logAwaiter(log, step), log, pidfile, awaitGone, stop, alive, signal: (pid, signal) => { harness.signal(must(parsePid(pid)), signal); }, advance, fakeProcess, now: () => Number(harness.time.clock.now()), close: () => { unpace(); return harness.close(); } };
}

export function daemonWorld(options: WorldOptions = {}): Promise<DaemonWorld> {
    return inProcessWorld(options);
}
