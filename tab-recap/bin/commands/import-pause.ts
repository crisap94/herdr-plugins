import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { must, parseDirectory } from '@stateforge-labs/session-ledger';
import { DaemonLock } from '#src/adapters/os/daemon-lock.ts';
import { releaseLock, takeLock, type LockOwner } from '#src/adapters/os/import-lock.ts';
import { parsePid } from '#src/recap/domain/pid.ts';
import { readLiveHosts } from '#src/adapters/os/hosts-file.ts';
import { Pidfile, type Switching } from '#src/adapters/os/pidfile.ts';
import type { ProcessTable } from '#src/adapters/os/process-table.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { markStopping } from '#src/adapters/os/stop-request.ts';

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

export const ownerOf = (deps: PauseDeps): LockOwner => ({ pid: must(parsePid(deps.self)), processes: deps.processes });

function setSwitches(root: string, deps: PauseDeps, switches: Readonly<Record<Host, Switching>>): void {
    const files = switchesOf(root, deps);
    for (const host of HOSTS.filter((one) => one === 'terminal' || existsSync(join(root, 'desktop')))) {
        files[host].disabled = switches[host];
    }
}

async function gone(root: string, deps: PauseDeps, first: number | null): Promise<number | null> {
    const asked = new Set(first === null ? [] : [first]);
    for (let step = 0; step < WAIT_STEPS; step += 1) {
        const running = runningOf(root, deps);
        if (running === null) {
            return null;
        }
        if (!asked.has(running)) {
            asked.add(running);
            stop(root, deps, running);
        }
        await deps.sleep(WAIT_STEP_MS);
    }
    return runningOf(root, deps);
}

function signalled(root: string, deps: PauseDeps): number | null {
    const stopped = runningOf(root, deps);
    if (stopped !== null) {
        stop(root, deps, stopped);
    }
    return stopped;
}

function stop(root: string, deps: PauseDeps, stopped: number): void {
    markStopping(must(parseDirectory(root)), must(parsePid(stopped)));
    try {
        deps.kill(stopped, 'SIGTERM');
    } catch {
        deps.say(`the daemon ${stopped} was already gone`);
        return;
    }
    deps.say(`stopping the daemon ${stopped} while the import writes`);
}

async function stoppedAndLocked(root: string, deps: PauseDeps, switches: Paused['switches'], hosts: readonly Host[]): Promise<PauseAnswer> {
    const stopped = signalled(root, deps);
    const left = await gone(root, deps, stopped);
    if (left !== null) {
        return { kind: 'still-running', pid: left };
    }
    const lock = takeLock(fsPathOf(root), ownerOf(deps));
    if (lock.kind === 'held') {
        return { kind: 'busy', pid: lock.holder?.pid ?? null };
    }
    return { kind: 'paused', paused: { switches, hosts: stopped === null ? [] : hosts, stopped } };
}

export async function pauseDaemon(root: string, deps: PauseDeps): Promise<PauseAnswer> {
    const files = switchesOf(root, deps);
    const switches = { terminal: files.terminal.disabled, desktop: files.desktop.disabled };
    const live = readLiveHosts(must(parseDirectory(root)));
    const hosts = HOSTS.filter((host) => live[host]?.state === 'connected');
    setSwitches(root, deps, { terminal: 'disabled', desktop: 'disabled' });
    let answer: PauseAnswer | null = null;
    try {
        answer = await stoppedAndLocked(root, deps, switches, hosts);
        return answer;
    } finally {
        if (answer?.kind !== 'paused') {
            setSwitches(root, deps, switches);
        }
    }
}

async function restartCodeOf(host: Host, deps: PauseDeps): Promise<number> {
    try {
        return await deps.restart(host);
    } catch {
        return 1;
    }
}

export async function resumeDaemon(root: string, paused: Paused, deps: PauseDeps): Promise<readonly Host[]> {
    setSwitches(root, deps, paused.switches);
    releaseLock(fsPathOf(root), ownerOf(deps));
    if (paused.stopped !== null && paused.hosts.length === 0) {
        deps.say('no host was connected before the import: start the daemon the way you usually do');
    }
    const failed: Host[] = [];
    for (const host of paused.hosts.filter((one) => paused.switches[one] === 'enabled')) {
        const code = await restartCodeOf(host, deps);
        if (code === 0) {
            deps.say(`started the daemon again for the ${host} host`);
        } else {
            failed.push(host);
        }
    }
    return failed;
}
