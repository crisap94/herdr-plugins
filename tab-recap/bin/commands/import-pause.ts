import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { must, parseDirectory } from '@stateforge-labs/session-ledger';
import { DaemonLock, type LockAnswer } from '#src/adapters/os/daemon-lock.ts';
import { readLiveHosts } from '#src/adapters/os/hosts-file.ts';
import { Pidfile, type Switching } from '#src/adapters/os/pidfile.ts';
import type { ProcessTable } from '#src/adapters/os/process-table.ts';
import { parsePid } from '#src/recap/domain/pid.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { IMPORT_FOLDER } from '#src/adapters/db/merge/session-import.ts';
import { markStopping } from '../stop-marker.ts';

export type Host = 'terminal' | 'desktop';

export interface PauseDeps {
    readonly kill: (pid: number, signal: NodeJS.Signals) => void;
    readonly sleep: (ms: number) => Promise<unknown>;
    readonly processes: ProcessTable;
    readonly restart: (host: Host) => Promise<number> | number;
    readonly say: (line: string) => void;
    readonly self: number;
}

export interface Paused {
    readonly switches: Readonly<Record<Host, Switching>>;
    readonly hosts: readonly Host[];
    readonly stopped: number | null;
}

export type PauseAnswer =
    | { readonly kind: 'paused'; readonly paused: Paused }
    | { readonly kind: 'still-running'; readonly pid: number }
    | { readonly kind: 'busy'; readonly pid: number | null };

const WAIT_STEP_MS = 200;
const WAIT_STEPS = 150;
const HOSTS: readonly Host[] = ['terminal', 'desktop'];

const switchesOf = (root: string, deps: PauseDeps): Readonly<Record<Host, Pidfile>> => ({
    terminal: new Pidfile(fsPathOf(root), { table: deps.processes }),
    desktop: new Pidfile(fsPathOf(join(root, 'desktop')), { table: deps.processes }),
});

function runningOf(root: string, deps: PauseDeps): number | null {
    const files = switchesOf(root, deps);
    return files.terminal.alive() ?? files.desktop.alive() ?? new DaemonLock(fsPathOf(root), { table: deps.processes }).liveHolder()?.pid ?? null;
}

const plainLockOf = (folder: string, deps: PauseDeps): DaemonLock => new DaemonLock(fsPathOf(folder), { table: deps.processes, alive: (pid) => deps.processes.alive(pid) });

const importFolderOf = (root: string): string => join(root, IMPORT_FOLDER);

function taken(lock: DaemonLock, deps: PauseDeps): LockAnswer {
    const pid = parsePid(deps.self);
    return pid.kind === 'ok' ? lock.acquire(pid.value, null) : { kind: 'held', holder: null };
}

function letGo(lock: DaemonLock, deps: PauseDeps): void {
    const pid = parsePid(deps.self);
    if (pid.kind === 'ok') {
        lock.release(pid.value);
    }
}

export function claimImport(root: string, deps: PauseDeps): LockAnswer {
    mkdirSync(importFolderOf(root), { recursive: true });
    return taken(plainLockOf(importFolderOf(root), deps), deps);
}

export function releaseImport(root: string, deps: PauseDeps): void {
    letGo(plainLockOf(importFolderOf(root), deps), deps);
}

function setSwitches(root: string, deps: PauseDeps, switches: Readonly<Record<Host, Switching>>): void {
    const files = switchesOf(root, deps);
    for (const host of HOSTS.filter((one) => one === 'terminal' || existsSync(join(root, 'desktop')))) {
        files[host].disabled = switches[host];
    }
}

async function gone(root: string, deps: PauseDeps): Promise<number | null> {
    for (let step = 0; step < WAIT_STEPS; step += 1) {
        const running = runningOf(root, deps);
        if (running === null) {
            return null;
        }
        await deps.sleep(WAIT_STEP_MS);
    }
    return runningOf(root, deps);
}

export async function pauseDaemon(root: string, deps: PauseDeps): Promise<PauseAnswer> {
    const files = switchesOf(root, deps);
    const switches = { terminal: files.terminal.disabled, desktop: files.desktop.disabled };
    const live = readLiveHosts(must(parseDirectory(root)));
    const hosts = HOSTS.filter((host) => live[host]?.state === 'connected');
    setSwitches(root, deps, { terminal: 'disabled', desktop: 'disabled' });
    const stopped = runningOf(root, deps);
    if (stopped !== null) {
        markStopping(root, stopped);
        deps.kill(stopped, 'SIGTERM');
        deps.say(`stopping the daemon ${stopped} while the import writes`);
    }
    const left = await gone(root, deps);
    if (left !== null) {
        setSwitches(root, deps, switches);
        return { kind: 'still-running', pid: left };
    }
    const lock = taken(plainLockOf(root, deps), deps);
    if (lock.kind === 'held') {
        setSwitches(root, deps, switches);
        return { kind: 'busy', pid: lock.holder?.pid ?? null };
    }
    return { kind: 'paused', paused: { switches, hosts: stopped === null ? [] : hosts, stopped } };
}

export async function resumeDaemon(root: string, paused: Paused, deps: PauseDeps): Promise<void> {
    setSwitches(root, deps, paused.switches);
    letGo(plainLockOf(root, deps), deps);
    if (paused.stopped !== null && paused.hosts.length === 0) {
        deps.say('no host was connected before the import: start the daemon the way you usually do');
    }
    for (const host of paused.hosts.filter((one) => paused.switches[one] === 'enabled')) {
        const code = await deps.restart(host);
        deps.say(`started the daemon again for the ${host} host (exit ${code})`);
    }
}
