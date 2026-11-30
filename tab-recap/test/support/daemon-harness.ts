import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { duration, instant, must, type Text, type Workplaces } from '@stateforge-labs/session-ledger';
import { Method, PROTOCOL } from '@stateforge-labs/herdr-sdk';
import { createFakeHerdr, type FakeHerdr } from '@stateforge-labs/herdr-sdk/test-kit';
import { scratch } from '@stateforge-labs/workplaces-git/testkit';
import { runDaemon, type DaemonDeps, type ExitCode } from '#src/daemon/run-daemon.ts';
import type { Cancel, Timers } from '#src/ports/timers.ts';
import { configOf } from '#src/daemon/config-of.ts';
import { environmentOf } from '#src/daemon/config.ts';
import { socketsOf } from '#src/daemon/host-sockets.ts';
import { readHostSockets } from '#src/adapters/os/hosts-file.ts';
import { resetHerdrClients } from '#src/adapters/herdr/client.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { parsePid, type Pid } from '#src/recap/domain/pid.ts';
import type { HarnessDirectory } from '#src/ports/harnesses.ts';
import { runCommand } from '../../bin/run-command.ts';
import type { CliDeps, CliIo } from '../../bin/cli-ports.ts';
import type { Spawned } from '../../bin/ensure-scope.ts';
import { fakeRuntime } from '#test/fakes/harness-runtime.ts';
import { FakeProcessTable, processRow } from '#test/support/fake-process-table.ts';
import { ManualTime } from '#test/support/manual-time.ts';
import { swapStreams, type Sink } from '#test/support/streams.ts';
import { overlay, type Env } from '#test/support/env-overlay.ts';

export type { Env } from '#test/support/env-overlay.ts';

export interface Ran { readonly code: number | null; readonly stdout: string; readonly stderr: string }

export interface Waiting { readonly within?: number; readonly after?: number }

export interface Found { readonly line: string; readonly cursor: number }

export interface RunningDaemon {
    readonly pid: Pid;
    readonly root: string;
    readonly stopped: Promise<ExitCode>;
    log(): string;
    awaitLog(pattern: RegExp, waiting?: Waiting): Promise<Found>;
    signal(signal: NodeJS.Signals): void;
}

export interface DaemonHarness {
    readonly herdr: FakeHerdr;
    readonly time: ManualTime;
    readonly processes: FakeProcessTable;
    readonly root: string;
    readonly stateDir: string;
    readonly home: string;
    readonly env: Env;
    start(over?: { readonly env?: Env }): RunningDaemon;
    signal(pid: Pid, sent: NodeJS.Signals): void;
    boot(over?: { readonly env?: Env }): Promise<RunningDaemon>;
    command(...argv: readonly string[]): Promise<Ran>;
    advance(ms: number): Promise<void>;
    close(): Promise<void>;
}

export interface HarnessOptions {
    readonly env?: Env;
}

export const DAEMON_COMMAND = 'bun /plugin/src/daemon/launch.mjs';
const FIRST_FAKE_PID = 4_194_400;
const SETTLE_MS = 5;
const WITHIN = 10_000;
const NO_REPOS: Workplaces = { repoOf: () => Promise.resolve({ kind: 'no-repo' }) };
const NO_HARNESSES: HarnessDirectory = { available: () => Promise.resolve({ kind: 'available', ids: [] }) };

const nap = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

function worldEnv(root: string, socket: string, extra: Env): Env {
    const home = join(root, 'home');
    return {
        HOME: home, TZ: 'UTC', XDG_CONFIG_HOME: join(home, 'config'), XDG_STATE_HOME: join(home, 'state'), XDG_DATA_HOME: join(home, 'data'), XDG_CACHE_HOME: join(home, 'cache'),
        HERDR_PLUGIN_CONFIG_DIR: join(root, 'config'), HERDR_PLUGIN_STATE_DIR: join(root, 'state'), TAB_RECAP_STATE: join(root, 'state'),
        HERDR_SOCKET_PATH: socket, HERDR_SOCKET: socket, HC_SOCKET: join(root, 'hc.sock'), TAB_RECAP_AUTOCOMPACT: 'off', TAB_RECAP_LOCALE: 'en', TAB_RECAP_SCOPE: 'off',
        TAB_RECAP_SELF_ROLL: 'off', TAB_RECAP_VIEW_SERVER: 'off',
        HERDR_PLUGIN_CONTEXT_JSON: JSON.stringify({ tab_id: 'w1:t1', pane_id: 'w1:p2' }),
        ...extra,
    };
}

interface OwnTimers { readonly timers: Timers; halt(): void }

const never = (): Promise<void> => new Promise<void>(() => undefined);

function ownTimers(base: Timers): OwnTimers {
    const live = new Set<Cancel>();
    let halted = false;
    const track = (start: (fire: () => void) => Cancel, fire: () => void, once: boolean): Cancel => {
        const holder: { cancel: Cancel } = { cancel: (): void => undefined };
        const forget = (): void => { live.delete(holder.cancel); };
        holder.cancel = start(() => { if (once) { forget(); } if (!halted) { fire(); } });
        live.add(holder.cancel);
        return (): void => { forget(); holder.cancel(); };
    };
    return {
        timers: {
            after: (wait, fire) => track((run) => base.after(wait, run), fire, true),
            every: (period, fire) => track((run) => base.every(period, run), fire, false),
            sleep: (wait) => (halted ? never() : base.sleep(wait).then(() => (halted ? never() : undefined))),
        },
        halt: (): void => { halted = true; [...live].forEach((cancel) => { cancel(); }); live.clear(); },
    };
}

interface Held {
    readonly stop: Set<() => void>;
    readonly stopped: Promise<ExitCode>;
    readonly cancel: () => void;
    readonly freeze: () => void;
    readonly frozen: () => boolean;
}

function signalled(running: Held, sent: NodeJS.Signals): () => void {
    if (sent === 'SIGKILL' || running.stop.size === 0) {
        return running.cancel;
    }
    if (sent === 'SIGSTOP') {
        return running.freeze;
    }
    return running.frozen() ? (): void => undefined : (): void => { [...running.stop].forEach((stop) => { stop(); }); };
}

export async function daemonHarness(options: HarnessOptions = {}): Promise<DaemonHarness> {
    const fixture = scratch('trd-');
    const { root } = fixture;
    const socket = join(root, 'h.sock');
    const env = worldEnv(root, socket, options.env ?? {});
    const stateDir = env['TAB_RECAP_STATE'] ?? join(root, 'state');
    const home = env['HOME'] ?? join(root, 'home');
    for (const directory of [stateDir, env['HERDR_PLUGIN_CONFIG_DIR'] ?? join(root, 'config'), join(home, 'config'), join(home, 'state'), join(home, 'data'), join(home, 'cache')]) {
        mkdirSync(directory, { recursive: true });
    }
    const restore = overlay(env);
    resetHerdrClients();
    const herdr = await createFakeHerdr({ socketPath: socket });
    herdr.reply(Method.SessionSnapshot, { type: 'session_snapshot', snapshot: { agents: [], layouts: [], panes: [], protocol: PROTOCOL, tabs: [], version: '0', workspaces: [] } });
    const time = new ManualTime(instant(Date.now()));
    const processes = new FakeProcessTable();
    const daemons = new Map<Pid, Held>();
    let nextPid = FIRST_FAKE_PID;
    const advance = async (ms: number): Promise<void> => { await time.advance(duration(ms)); await nap(SETTLE_MS); };

    const deliver = (pid: Pid, sent: NodeJS.Signals): void => {
        const running = daemons.get(pid);
        if (running !== undefined) {
            signalled(running, sent)();
        }
    };

    const start = (over: { readonly env?: Env } = {}): RunningDaemon => {
        nextPid += 1;
        const pid = must(parsePid(nextPid));
        const merged = { ...env, ...over.env };
        const reader = environmentOf(merged);
        const daemonRoot = merged['TAB_RECAP_STATE'] ?? stateDir;
        const logPath = join(daemonRoot, 'daemon.log');
        mkdirSync(daemonRoot, { recursive: true });
        const stops = new Set<() => void>();
        const kills = new Set<() => void>();
        const dead = { value: false };
        const exits: ((code: ExitCode) => void)[] = [];
        const failures: ((error: unknown) => void)[] = [];
        const stopped = new Promise<ExitCode>((resolve, reject) => { exits.push(resolve); failures.push(reject); });
        const exited = (code: ExitCode): void => { processes.exit(pid); exits.forEach((resolve) => { resolve(code); }); };
        const own = ownTimers(time.timers);
        processes.put(processRow(pid, DAEMON_COMMAND));
        const deps: DaemonDeps = {
            env: reader, config: configOf(reader, fsPathOf(home)), home: fsPathOf(home), self: pid, processes,
            pause: (span): void => { time.clock.set(time.clock.now() + span); },
            clock: time.clock, timers: own.timers, startedAt: time.clock.now(),
            signals: {
                onStop: (stop) => { if (!dead.value) { stops.add(stop); } return (): void => { stops.delete(stop); }; },
                onKill: (kill) => { if (dead.value) { kill(); return (): void => undefined; } kills.add(kill); return (): void => { kills.delete(kill); }; },
            },
            exit: (code): void => { exited(code); },
            log: (line: Text): void => { if (processes.alive(pid) === 'live') { appendFileSync(logPath, `${line}\n`); } },
            runtime: fakeRuntime({ scripts: {} }), harnesses: NO_HARNESSES, repos: NO_REPOS,
            sockets: (at) => socketsOf(readHostSockets(at), merged),
        };
        void runDaemon(deps).then((code): ExitCode => { if (!dead.value && stops.size === 0) { exited(code); } return code; }, (error: unknown): ExitCode => { if (!dead.value) { processes.exit(pid); failures.forEach((reject) => { reject(error); }); } return 1; });
        let frozen = false;
        daemons.set(pid, { stop: stops, stopped, cancel: (): void => { if (dead.value) { return; } dead.value = true; [...kills].forEach((kill) => { kill(); }); kills.clear(); stops.clear(); own.halt(); exited(1); }, freeze: (): void => { frozen = true; own.halt(); }, frozen: () => frozen });
        const log = (): string => { try { return readFileSync(logPath, 'utf8'); } catch { return ''; } };
        const awaitLog = async (pattern: RegExp, waiting: Waiting = {}): Promise<Found> => {
            const from = waiting.after ?? 0;
            const deadline = Date.now() + (waiting.within ?? WITHIN);
            for (;;) {
                const found = pattern.exec(log().slice(from));
                if (found !== null) {
                    return { line: found[0], cursor: from + found.index + found[0].length };
                }
                if (Date.now() > deadline) {
                    throw new Error(`timed out: no log line matched ${pattern}; the log ends: ${log().slice(-400)}`);
                }
                await nap(SETTLE_MS);
            }
        };
        const signal = (sent: NodeJS.Signals): void => { deliver(pid, sent); };
        return { pid, root: daemonRoot, stopped, log, awaitLog, signal };
    };
    const boot = (over: { readonly env?: Env } = {}): Promise<RunningDaemon> => Promise.resolve(start(over));

    const cliDeps = (io: CliIo): CliDeps => ({
        ensure: {
            self: must(parsePid(FIRST_FAKE_PID)), scope: (line) => ({ line, scoping: 'off' }),
            alive: (pid) => processes.alive(must(parsePid(pid))) === 'live', cmdline: (pid) => processes.command(must(parsePid(pid))) ?? '',
            sleep: (ms) => advance(ms), now: () => time.clock.now(), log: (line, to): void => { (to === 'stdout' ? io.out : io.err)(line); },
            spawn: (_command, _args, spawned): Spawned => {
                start({ env: Object.fromEntries(Object.entries(spawned.env ?? {}).filter((entry): entry is [string, string] => entry[1] !== undefined)) });
                return { pid: nextPid, unref: (): void => undefined };
            },
        },
        kill: (pid, signal) => {
            if (processes.alive(must(parsePid(pid))) !== 'live' || !daemons.has(must(parsePid(pid)))) {
                throw Object.assign(new Error(`kill ${pid}: no such fake process`), { code: 'ESRCH' });
            }
            deliver(must(parsePid(pid)), signal);
        },
        sleep: (ms) => advance(ms),
        processes,
    });

    const command = async (...argv: readonly string[]): Promise<Ran> => {
        const sink: Sink = { out: '', err: '' };
        const io: CliIo = { out: (line) => { sink.out += `${line}\n`; }, err: (line) => { sink.err += `${line}\n`; } };
        const restoreStreams = swapStreams('', sink);
        try {
            const code = await runCommand(argv, env, io, cliDeps(io), configOf(environmentOf(env), fsPathOf(home)));
            return { code, stdout: sink.out, stderr: sink.err };
        } finally {
            restoreStreams();
        }
    };

    const close = async (): Promise<void> => {
        for (const running of daemons.values()) {
            [...running.stop].forEach((stop) => { stop(); });
        }
        for (let spins = 0; spins < 200 && [...daemons.keys()].some((pid) => processes.alive(pid) === 'live'); spins += 1) {
            await advance(1_000);
        }
        daemons.forEach((running) => { signalled(running, 'SIGKILL')(); });
        const lingering = [...daemons.keys()].filter((pid) => processes.alive(pid) === 'live');
        await herdr.stop();
        resetHerdrClients();
        if (lingering.length > 0) {
            throw new Error(`daemons ${lingering.join(', ')} are still live, so the harness keeps their environment`);
        }
        restore();
        fixture.clean();
    };

    return { herdr, time, processes, root, stateDir, home, env, start, signal: deliver, boot, command, advance, close };
}
