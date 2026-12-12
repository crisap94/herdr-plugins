import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { duration, instant, must, textOf, type Directory, type Instant, type Text } from '@stateforge-labs/session-ledger';
import type { HostShown } from '#src/i18n/messages.ts';
import { RECAP_HOST_NAMES, type RecapHostName } from '#src/ports/recap-host.ts';
import { fsPathOf, type FsPath } from '#src/recap/domain/fs-path.ts';
import { parsePid, type Pid } from '#src/recap/domain/pid.ts';
import { writeAtomically } from './atomic-file.ts';
import { stopMarkerOf } from './stop-request.ts';
import { blockingPause, type Pause } from './process-table.ts';

export type HostState = HostShown;

export const HOST_STATES: readonly HostState[] = ['connected', 'blind', 'off', 'blocked'];

export interface HostSocket {
    readonly socket: FsPath;
}

export type HostSockets = Partial<Readonly<Record<RecapHostName, HostSocket>>>;

export interface LiveHostEntry {
    readonly socket: FsPath | null;
    readonly state: HostState;
    readonly at: Instant;
}

export type LiveHosts = Partial<Readonly<Record<RecapHostName, LiveHostEntry>>>;

export type StarterEnv = Readonly<NodeJS.ProcessEnv>;

export type StarterKey = 'HERDR_SOCKET_PATH' | 'HERDR_SOCKET' | 'HC_SOCKET' | 'XDG_RUNTIME_DIR' | 'HC_SESSION';

export type HostsMatch = 'same' | 'changed';

export type LockTaken = 'taken' | 'busy';

export const MERGE_BLOCKED = 'merge-blocked';

const HOSTS_FILE = 'hosts.json';
const LIVE_FILE = 'hosts.live.json';
const LOCK_STALE_MS = 5_000;
const LOCK_WAIT_MS = 6_000;
const LOCK_RETRY_MS = duration(25);
const RUN_ROOT = '/run/user';
const CORE_FOLDER = 'herdr-core';
const DEFAULT_SESSION = 'default';

const envText = (env: StarterEnv, key: StarterKey): Text | null => {
    const value = env[key];
    return value === undefined || value === '' ? null : textOf(value);
};

export function herdrSocketOf(env: StarterEnv): FsPath | null {
    const found = envText(env, 'HERDR_SOCKET_PATH') ?? envText(env, 'HERDR_SOCKET');
    return found === null ? null : fsPathOf(found);
}

export function hcSocketOf(env: StarterEnv): FsPath {
    const direct = envText(env, 'HC_SOCKET');
    if (direct !== null) {
        return fsPathOf(direct);
    }
    const runtime = envText(env, 'XDG_RUNTIME_DIR') ?? join(RUN_ROOT, String(process.getuid?.() ?? 0));
    return fsPathOf(join(runtime, CORE_FOLDER, `${envText(env, 'HC_SESSION') ?? DEFAULT_SESSION}.sock`));
}

export function parseHostSockets(input: unknown): HostSockets {
    return Object.fromEntries(RECAP_HOST_NAMES.flatMap((name) => {
        const entry: unknown = typeof input === 'object' && input !== null ? Reflect.get(input, name) : undefined;
        const socket: unknown = typeof entry === 'object' && entry !== null ? Reflect.get(entry, 'socket') : undefined;
        return typeof socket === 'string' && socket !== '' ? [[name, { socket: fsPathOf(socket) }]] : [];
    }));
}

export function parseLiveHosts(input: unknown): LiveHosts {
    return Object.fromEntries(RECAP_HOST_NAMES.flatMap((name) => {
        const entry: unknown = typeof input === 'object' && input !== null ? Reflect.get(input, name) : undefined;
        const fields = typeof entry === 'object' && entry !== null ? entry : {};
        const socket: unknown = Reflect.get(fields, 'socket');
        const at: unknown = Reflect.get(fields, 'at');
        const state = HOST_STATES.find((each) => each === Reflect.get(fields, 'state'));
        return state === undefined ? [] : [[name, { socket: typeof socket === 'string' && socket !== '' ? fsPathOf(socket) : null, state, at: instant(typeof at === 'number' ? at : 0) }]];
    }));
}

export function readHostSockets(root: Directory): HostSockets {
    try {
        return parseHostSockets(JSON.parse(readFileSync(join(root, HOSTS_FILE), 'utf8')));
    } catch {
        return {};
    }
}

export interface LiveRecord {
    readonly writer: Pid | null;
    readonly hosts: LiveHosts;
}

export function parseLiveRecord(input: unknown): LiveRecord {
    const pid = parsePid(typeof input === 'object' && input !== null ? Reflect.get(input, 'pid') : undefined);
    return { writer: pid.kind === 'ok' ? pid.value : null, hosts: parseLiveHosts(input) };
}

function readLiveRecord(root: Directory): LiveRecord {
    try {
        return parseLiveRecord(JSON.parse(readFileSync(join(root, LIVE_FILE), 'utf8')));
    } catch {
        return { writer: null, hosts: {} };
    }
}

export function readLiveHosts(root: Directory): LiveHosts {
    return readLiveRecord(root).hosts;
}

export function writeLiveHosts(root: Directory, hosts: LiveHosts, writer: Pid): void {
    writeAtomically(fsPathOf(join(root, LIVE_FILE)), textOf(`${JSON.stringify({ pid: writer, ...hosts })}\n`));
}

export interface HostsLockDeps {
    readonly self: Pid;
    readonly pause: Pause;
    readonly now: () => Instant;
}

const HOSTS_LOCK_DEFAULTS: HostsLockDeps = { self: must(parsePid(process.pid)), pause: blockingPause, now: () => instant(Date.now()) };

function takeLock(path: FsPath, deps: HostsLockDeps): LockTaken {
    try {
        writeFileSync(path, `${deps.self}\n`, { flag: 'wx' });
        return 'taken';
    } catch (error) {
        if (Reflect.get(Object(error), 'code') !== 'EEXIST') {
            throw error;
        }
        if (deps.now() - (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0) > LOCK_STALE_MS) {
            rmSync(path, { force: true });
        }
        return 'busy';
    }
}

export function writeHostSocket(root: Directory, host: RecapHostName, socket: FsPath, given: Partial<HostsLockDeps> = {}): void {
    const deps = { ...HOSTS_LOCK_DEFAULTS, ...given };
    const lock = fsPathOf(join(root, `${HOSTS_FILE}.lock`));
    const deadline = deps.now() + LOCK_WAIT_MS;
    while (takeLock(lock, deps) === 'busy') {
        if (deps.now() > deadline) {
            return;
        }
        deps.pause(LOCK_RETRY_MS);
    }
    try {
        const next = { ...readHostSockets(root), [host]: { socket } };
        writeAtomically(fsPathOf(join(root, HOSTS_FILE)), textOf(`${JSON.stringify(next)}\n`));
    } finally {
        rmSync(lock, { force: true });
    }
}

export type HostSwitch = 'on' | 'off';

export function writeHostSwitch(folder: Directory, switching: HostSwitch): void {
    const path = fsPathOf(join(folder, 'disabled'));
    if (switching === 'off') {
        writeAtomically(path, textOf(`${Date.now()}\n`));
    } else {
        rmSync(path, { force: true });
    }
}

export function clearStopping(root: Directory): void {
    rmSync(stopMarkerOf(root), { force: true });
}

export function retargetLiveHost(root: Directory, host: RecapHostName, socket: FsPath, writer: Pid): void {
    const record = readLiveRecord(root);
    const entry = record.hosts[host];
    if (entry === undefined || record.writer !== writer) {
        return;
    }
    writeLiveHosts(root, { ...record.hosts, [host]: { ...entry, socket } }, writer);
}

export function recordStarterSocket(root: Directory, host: RecapHostName, env: StarterEnv, deps: Partial<HostsLockDeps> = {}): void {
    const socket = host === 'terminal' ? herdrSocketOf(env) : hcSocketOf(env);
    if (socket !== null) {
        writeHostSocket(root, host, socket, deps);
    }
}

export function hostsMatch(root: Directory, host: RecapHostName, holder: Pid): HostsMatch {
    const record = readLiveRecord(root);
    const live = record.hosts[host];
    if (live === undefined || record.writer !== holder) {
        return 'same';
    }
    if (live.state === 'blocked') {
        return existsSync(join(root, MERGE_BLOCKED)) ? 'same' : 'changed';
    }
    const wanted = readHostSockets(root)[host];
    return wanted === undefined || wanted.socket === live.socket ? 'same' : 'changed';
}
