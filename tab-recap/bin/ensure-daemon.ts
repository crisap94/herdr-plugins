import { spawn, type SpawnOptions } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { instant, must, parseDirectory, parseText, textOf } from '@stateforge-labs/session-ledger';
import { DaemonLock, type LockHolder } from '#src/adapters/os/daemon-lock.ts';
import { hostsMatch, MERGE_BLOCKED, recordStarterSocket } from '#src/adapters/os/hosts-file.ts';

export { MERGE_BLOCKED };
import { NOT_SCOPED, scopedLine } from '#src/adapters/os/scope-spawn.ts';
import type { RecapHostName } from '#src/ports/recap-host.ts';
import { Pidfile } from '#src/adapters/os/pidfile.ts';
import { codeVersion } from '#src/adapters/os/plugin-version.ts';
import { messagesOf } from '#src/daemon/config.ts';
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
const PLUGIN = dirname(dirname(fileURLToPath(import.meta.url)));

export type Ensured = 'running' | 'started' | 'stopping' | 'failed';

export interface Spawned {
    readonly pid?: number | undefined;
    unref(): void;
}

export interface EnsureDeps {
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
    readonly launcher: string;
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
    if (current === null || version === null) {
        return current !== null;
    }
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
        if (holder !== null) {
            return { root: at, pid: holder.pid };
        }
        const legacy = namedPid(join(at, 'daemon.pid'));
        return legacy !== null && this.isDaemon(legacy) ? { root: at, pid: legacy } : null;
    };

    async stopping(): Promise<boolean> {
        if (this.options.markers === 'skip') {
            return false;
        }
        for (const at of [this.options.root, ...this.options.markerRoots]) {
            if (await stillStopping(at, this.isDaemon, this.deps.sleep, this.deps.now)) {
                return true;
            }
        }
        return false;
    }

    unwedged(live: Target | null): Target | null {
        if (live === null || this.options.wedged === 'spare' || beatAge(this.options.root, this.deps.now()) <= WEDGED_MS) {
            return live;
        }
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
    if (options.host !== undefined && existsSync(options.root)) {
        recordStarterSocket(must(parseDirectory(options.root)), options.host, options.env);
    }
}

export async function ensureDaemon(options: EnsureOptions): Promise<Ensured> {
    const run = new Ensure(options);
    if (await run.stopping()) {
        return run.stillClosing();
    }
    recordOwnSocket(options);
    const holder = run.lock.liveHolder();
    const live = run.unwedged(holder === null ? run.liveAt(options.root) : { root: options.root, pid: holder.pid });
    const kept = run.kept(live, holder);
    if (kept !== null) {
        if (options.running !== 'quiet') {
            run.say(run.t.daemonRunning(kept.pid));
        }
        return 'running';
    }
    if (options.mode === 'replace') {
        const found = options.markerRoots.map(run.liveAt).filter((target): target is Target => target !== null);
        const targets = (live === null ? found : [live, ...found]).filter((target, index, all) => all.findIndex((other) => other.pid === target.pid) === index);
        if (targets.length > 0 && await takeover(targets, run) === 'stopping') {
            return run.stillClosing();
        }
    }
    return launch(run);
}

async function takeover(targets: readonly Target[], run: Ensure): Promise<'done' | 'stopping'> {
    const signalled = targets.filter((target) => run.isDaemon(target.pid));
    for (const target of signalled) {
        markStopping(target.root, target.pid);
        run.deps.kill(target.pid, 'SIGTERM');
    }
    const started = run.deps.now();
    while (signalled.some((target) => run.isDaemon(target.pid))) {
        if (run.deps.now() - started >= TAKEOVER_WAIT_MS) {
            return 'stopping';
        }
        await run.deps.sleep(TAKEOVER_POLL_MS);
    }
    signalled.forEach((target) => { stoppingPid(target.root, run.isDaemon); });
    return 'done';
}

const isExisting = (error: unknown): boolean => typeof error === 'object' && error !== null && Reflect.get(error, 'code') === 'EEXIST';

function createStarting(path: string): 'created' | 'exists' {
    try {
        writeFileSync(path, `${process.pid}\n`, { flag: 'wx' });
        return 'created';
    } catch (error) {
        if (isExisting(error)) {
            return 'exists';
        }
        throw error;
    }
}

function claimStarting(path: string, deps: EnsureDeps): boolean {
    if (createStarting(path) === 'created') {
        return true;
    }
    const owner = namedPid(path);
    if (owner === null || !deps.alive(owner) || deps.now() - (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0) > STARTING_STALE_MS) {
        rmSync(path, { force: true });
        return createStarting(path) === 'created';
    }
    return false;
}

type Attempt = 'first' | 'last';

async function awaitHolder(run: Ensure, attempt: Attempt): Promise<Ensured> {
    const until = run.deps.now() + STARTING_WAIT_MS;
    let holder = run.lock.liveHolder();
    while (holder === null && run.deps.now() < until) {
        await run.deps.sleep(STARTING_POLL_MS);
        holder = run.lock.liveHolder();
    }
    if (holder !== null) {
        run.say(run.t.daemonRunning(holder.pid));
        return 'running';
    }
    return attempt === 'first' ? launch(run, 'last') : 'failed';
}

async function launch(run: Ensure, attempt: Attempt = 'first'): Promise<Ensured> {
    const root = run.options.root;
    if (run.options.makeRoot) {
        mkdirSync(root, { recursive: true });
    }
    const starting = join(root, 'daemon.starting');
    if (!claimStarting(starting, run.deps)) {
        return awaitHolder(run, attempt);
    }
    try {
        const logPath = new Pidfile(fsPathOf(root)).logPath;
        const out = openSync(logPath, 'a');
        const scoped = scopedLine({ command: textOf(process.execPath), args: [textOf(run.options.launcher)] }, must(parseDirectory(root)), run.options.env, instant(run.deps.now()));
        if (scoped.scoping === 'unscoped') {
            writeSync(out, `${new Date(run.deps.now()).toISOString()} ${NOT_SCOPED}\n`);
        }
        const child = run.deps.spawn(scoped.line.command, scoped.line.args, {
            cwd: PLUGIN, detached: true, stdio: ['ignore', out, out], env: { ...run.options.env, TAB_RECAP_STATE: root },
        });
        child.unref();
        run.say(run.t.daemonStarted(must(parseText(String(child.pid ?? '?'))), must(parseText(logPath))));
        return 'started';
    } finally {
        rmSync(starting, { force: true });
    }
}
