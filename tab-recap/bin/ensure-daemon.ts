import { spawn, type SpawnOptions } from 'node:child_process';
import { accessSync, constants, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { instant, must, parseDirectory, parseText, textOf } from '@stateforge-labs/session-ledger';
import { DaemonLock, type LockHolder } from '#src/adapters/os/daemon-lock.ts';
import { hostsMatch, MERGE_BLOCKED, readLiveHosts, recordStarterSocket } from '#src/adapters/os/hosts-file.ts';

export { MERGE_BLOCKED };
import { installOf, LAUNCHERS, ownLine, type LaunchLine } from '#src/host/install.mjs';
import { BINARY, STAMP, watchedOf } from './inputs.ts';
import { servicePid, spawnScoped, systemScope, type ScopeLine, type Spawned } from './ensure-scope.ts';
import type { RecapHostName } from '#src/ports/recap-host.ts';
import { Pidfile } from '#src/adapters/os/pidfile.ts';
import { codeVersion } from '#src/adapters/os/plugin-version.ts';
import { messagesOf, systemConfig } from '#src/daemon/config.ts';
import type { Messages } from '#src/i18n/index.ts';
import { parsePid, type Pid } from '#src/recap/domain/pid.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { commandOf, isDaemonCommand, markStopping, stillStopping, stoppingPid } from './stop-marker.ts';

export const TAKEOVER_WAIT_MS = 45_000;
export const TAKEOVER_POLL_MS = 250;
export const STARTING_STALE_MS = 10_000;
export const STARTING_WAIT_MS = STARTING_STALE_MS + 1_000;
const STARTING_POLL_MS = 100;
const WEDGED_MS = 180_000;
const PLUGIN = installOf().root;

export type Ensured = 'running' | 'started' | 'stopping' | 'failed';

export type { Spawned };

export interface EnsureDeps {
    readonly self: Pid;
    readonly scope: ScopeLine;
    readonly alive: (pid: number) => boolean;
    readonly cmdline: (pid: number) => string;
    readonly sleep: (ms: number) => Promise<unknown>;
    readonly now: () => number;
    readonly spawn: (command: string, args: readonly string[], options: SpawnOptions) => Spawned;
    readonly kill: (pid: number, signal: NodeJS.Signals) => void;
    readonly log: (line: string, to: 'stdout' | 'stderr') => void;
}

export interface EnsureOptions {
    readonly root: string;
    readonly line: LaunchLine;
    readonly mode: 'keep' | 'replace';
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly markerRoots: readonly string[];
    readonly wedged: 'announce' | 'quiet' | 'spare';
    readonly running?: 'say' | 'quiet';
    readonly makeRoot: boolean;
    readonly markers: 'check' | 'skip';
    readonly reason?: 'hosts-changed';
    readonly host?: RecapHostName;
    readonly messages?: Messages['cli'];
    readonly deps?: Partial<EnsureDeps>;
}

interface Target {
    readonly root: string;
    readonly pid: Pid;
}

const DEFAULT_DEPS: EnsureDeps = {
    self: must(parsePid(String(process.pid))),
    scope: systemScope,
    alive: (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } },
    cmdline: commandOf,
    sleep: delay,
    now: Date.now,
    spawn: (command, args, options) => spawn(command, args, options),
    kill: (pid, signal) => { process.kill(pid, signal); },
    log: (line, to) => { if (to === 'stdout') { console.log(line); } else { console.error(line); } },
};

export const exitCodeOf = (ensured: Ensured): number => (ensured === 'running' || ensured === 'started' ? 0 : 1);

const partsOf = (version: string): number[] => version.split('.').map((part) => Number.parseInt(part, 10) || 0);

export function olderThan(version: string | null, current: string | null): boolean {
    if (current === null || version === null) { return current !== null; }
    const left = partsOf(version);
    const right = partsOf(current);
    const at = Array.from({ length: Math.max(left.length, right.length) }, (_, index) => index).find((index) => (left[index] ?? 0) !== (right[index] ?? 0));
    return at !== undefined && (left[at] ?? 0) < (right[at] ?? 0);
}

const namedPid = (path: string): Pid | null => {
    try {
        const parsed = parsePid(readFileSync(path, 'utf8').trim());
        return parsed.kind === 'ok' ? parsed.value : null;
    } catch {
        return null;
    }
};

const beatAge = (root: string, now: number): number => now - (statSync(join(root, 'daemon.beat'), { throwIfNoEntry: false })?.mtimeMs ?? now);

class Ensure {
    readonly deps: EnsureDeps;
    readonly t: Messages['cli'];
    readonly lock: DaemonLock;
    readonly options: EnsureOptions;

    constructor(options: EnsureOptions) {
        this.options = options;
        this.deps = { ...DEFAULT_DEPS, ...options.deps };
        this.t = options.messages ?? messagesOf().cli;
        this.lock = this.lockAt(options.root);
    }

    readonly isDaemon = (pid: number): boolean => this.deps.alive(pid) && isDaemonCommand(this.deps.cmdline(pid));

    say(line: string): void { this.deps.log(`tab-recap: ${line}`, 'stdout'); }

    stillClosing(): Ensured {
        this.deps.log(`tab-recap: 1 — ${this.t.daemonStillStopping}`, 'stderr');
        return 'stopping';
    }

    lockAt(at: string): DaemonLock {
        return new DaemonLock(fsPathOf(at), { alive: (pid) => (this.isDaemon(pid) ? 'live' : 'dead'), now: () => instant(this.deps.now()) });
    }

    readonly liveAt = (at: string): Target | null => {
        const holder = this.lockAt(at).liveHolder();
        if (holder !== null) { return { root: at, pid: holder.pid }; }
        const legacy = namedPid(join(at, 'daemon.pid'));
        return legacy !== null && this.isDaemon(legacy) ? { root: at, pid: legacy } : null;
    };

    async stopping(): Promise<boolean> {
        if (this.options.markers === 'skip') { return false; }
        for (const at of [this.options.root, ...this.options.markerRoots]) {
            if (await stillStopping(at, this.isDaemon, this.deps.sleep, this.deps.now)) { return true; }
        }
        return false;
    }

    unwedged(live: Target | null): Target | null {
        if (live === null || this.options.wedged === 'spare' || beatAge(this.options.root, this.deps.now()) <= WEDGED_MS) { return live; }
        if (this.options.wedged === 'announce') {
            this.say(this.t.daemonWedged(live.pid));
        }
        this.deps.kill(live.pid, 'SIGKILL');
        new Pidfile(fsPathOf(this.options.root)).release(live.pid);
        this.lock.release(live.pid);
        return null;
    }

    kept(live: Target | null, holder: LockHolder | null): Target | null {
        const current = holder !== null && this.options.reason !== 'hosts-changed' && !olderThan(holder.version, codeVersion()) && (this.options.host === undefined || hostsMatch(must(parseDirectory(this.options.root)), this.options.host, holder.pid) === 'same');
        const spared = this.options.wedged === 'spare' && beatAge(this.options.root, this.deps.now()) > WEDGED_MS;
        return this.options.mode === 'keep' || current || spared ? live : null;
    }
}

function recordOwnSocket(options: EnsureOptions): void {
    if (options.host !== undefined && existsSync(options.root)) { recordStarterSocket(must(parseDirectory(options.root)), options.host, options.env); }
}

export async function ensureDaemon(options: EnsureOptions): Promise<Ensured> {
    const run = new Ensure(options);
    if (await run.stopping()) { return run.stillClosing(); }
    recordOwnSocket(options);
    const holder = run.lock.liveHolder();
    const live = run.unwedged(holder === null ? run.liveAt(options.root) : { root: options.root, pid: holder.pid });
    const kept = run.kept(live, holder);
    if (kept !== null) {
        if (options.running !== 'quiet') { run.say(run.t.daemonRunning(kept.pid)); }
        return 'running';
    }
    if (options.mode === 'replace') {
        const found = options.markerRoots.map(run.liveAt).filter((target): target is Target => target !== null);
        const targets = (live === null ? found : [live, ...found]).filter((target, index, all) => all.findIndex((other) => other.pid === target.pid) === index);
        if (targets.length > 0 && await takeover(targets, run) === 'stopping') { return run.stillClosing(); }
    }
    return launch(run);
}

async function takeover(targets: readonly Target[], run: Ensure): Promise<'done' | 'stopping'> {
    const signalled = targets.filter((target) => run.isDaemon(target.pid));
    for (const target of signalled) { markStopping(target.root, target.pid); run.deps.kill(target.pid, 'SIGTERM'); }
    const started = run.deps.now();
    while (signalled.some((target) => run.isDaemon(target.pid))) {
        if (run.deps.now() - started >= TAKEOVER_WAIT_MS) { return 'stopping'; }
        await run.deps.sleep(TAKEOVER_POLL_MS);
    }
    signalled.forEach((target) => { stoppingPid(target.root, run.isDaemon); });
    return 'done';
}

const isExisting = (error: unknown): boolean => typeof error === 'object' && error !== null && Reflect.get(error, 'code') === 'EEXIST';

function createStarting(path: string, self: Pid): 'created' | 'exists' {
    try {
        writeFileSync(path, `${self}\n`, { flag: 'wx' });
        return 'created';
    } catch (error) { if (isExisting(error)) { return 'exists'; } throw error; }
}

function claimStarting(path: string, deps: EnsureDeps): boolean {
    if (createStarting(path, deps.self) === 'created') { return true; }
    const owner = namedPid(path);
    if (owner === null || !deps.alive(owner) || deps.now() - (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0) > STARTING_STALE_MS) {
        rmSync(path, { force: true }); return createStarting(path, deps.self) === 'created';
    }
    return false;
}

type Attempt = 'first' | 'last';

async function awaitLiveHolder(run: Ensure): Promise<LockHolder | null> {
    const until = run.deps.now() + STARTING_WAIT_MS;
    let holder = run.lock.liveHolder();
    while (holder === null && run.deps.now() < until) { await run.deps.sleep(STARTING_POLL_MS); holder = run.lock.liveHolder(); }
    return holder;
}

async function awaitHolder(run: Ensure, attempt: Attempt): Promise<Ensured> {
    const holder = await awaitLiveHolder(run);
    if (holder !== null) { run.say(run.t.daemonRunning(holder.pid)); return 'running'; }
    return attempt === 'first' ? launch(run, 'last') : 'failed';
}

async function launch(run: Ensure, attempt: Attempt = 'first'): Promise<Ensured> {
    const root = run.options.root;
    if (run.options.makeRoot) { mkdirSync(root, { recursive: true }); }
    const starting = join(root, 'daemon.starting');
    if (!claimStarting(starting, run.deps)) { return awaitHolder(run, attempt); }
    try {
        const logPath = new Pidfile(fsPathOf(root)).logPath;
        const out = openSync(logPath, 'a');
        const daemon = { deps: run.deps, line: run.options.line, root, env: run.options.env, plugin: PLUGIN, log: out, logPath };
        const { child, scoping } = spawnScoped(daemon);
        const pid = scoping === 'service' ? await servicePid(daemon, () => awaitLiveHolder(run)) : child.pid;
        run.say(run.t.daemonStarted(must(parseText(String(pid ?? '?'))), must(parseText(logPath))));
        return 'started';
    } finally {
        rmSync(starting, { force: true });
    }
}

type Environment = Readonly<Record<string, string | undefined>>;

export const EITHER_HOST_WORD = '--either-host';
const VERSION = /^version = "([^"]*)"/m;

function freshBinaryOf(root: string, env: Environment): string | null {
    const binary = join(root, BINARY);
    try {
        accessSync(binary, constants.X_OK);
        const version = VERSION.exec(readFileSync(join(root, 'herdr-plugin.toml'), 'utf8'))?.[1];
        const stamped = readFileSync(join(root, STAMP), 'utf8').split('\n')[0];
        const built = statSync(binary).mtimeMs;
        return (env.TAB_RECAP_FROM_SOURCE ?? '') === '' && version !== undefined && stamped === `version=${version}` && !watchedOf(root).some((path) => statSync(path).mtimeMs > built) ? binary : null;
    } catch { return null; }
}

export function daemonLineOf(env: Environment, root: string = PLUGIN): LaunchLine {
    const binary = freshBinaryOf(root, env);
    return binary === null ? ownLine(installOf(), 'daemon') : { command: fsPathOf(binary), args: [textOf('launch'), textOf('daemon'), textOf(join(root, LAUNCHERS.daemon))] };
}

const desktopWanted = (root: string, desktop: string): boolean => !existsSync(join(desktop, 'disabled')) && (existsSync(desktop) || readLiveHosts(must(parseDirectory(root)))['desktop']?.state === 'connected');

const ownDaemonRoot = (rolled: string, env: Environment): boolean => basename(rolled) === 'desktop' && (env['TAB_RECAP_HOSTS'] === 'desktop' || env['TAB_RECAP_GUI_DIR'] === rolled);

export function eitherHostPlans(rolled: string, env: Environment, line: LaunchLine = daemonLineOf(env)): readonly EnsureOptions[] {
    const isOwn = ownDaemonRoot(rolled, env);
    const root = isOwn ? dirname(rolled) : rolled;
    const desktop = join(root, 'desktop');
    const [terminalOn, desktopOn, blocked] = [!existsSync(join(root, 'disabled')), desktopWanted(root, desktop), existsSync(join(root, MERGE_BLOCKED))];
    const base = { line, running: 'quiet', makeRoot: true, markers: 'check' } as const;
    const shared: EnsureOptions = { ...base, root, env, mode: 'replace', markerRoots: blocked ? [] : [desktop], wedged: terminalOn ? 'announce' : 'spare' };
    const own: EnsureOptions = { ...base, root: desktop, mode: 'keep', markerRoots: [], wedged: 'spare', env: { ...env, TAB_RECAP_STATE: desktop, TAB_RECAP_HOSTS: 'desktop', TAB_RECAP_FRONTEND: 'gui', TAB_RECAP_GUI_DIR: desktop } };
    if (isOwn) { return desktopOn ? [own] : []; }
    return terminalOn || (desktopOn && !blocked) ? [shared] : [];
}

export async function ensureEither(root: string, env: Environment, deps?: Partial<EnsureDeps>): Promise<Ensured> {
    const results: Ensured[] = [];
    for (const plan of eitherHostPlans(root, env)) { results.push(await ensureDaemon(deps === undefined ? plan : { ...plan, deps })); }
    return (['failed', 'stopping', 'started'] as const).find((each) => results.includes(each)) ?? 'running';
}

if (import.meta.main && process.argv.includes(EITHER_HOST_WORD)) { process.exitCode = exitCodeOf(await ensureEither(systemConfig().stateDirectory(), process.env)); }
