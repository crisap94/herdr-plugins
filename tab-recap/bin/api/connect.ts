import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { API_SOCKET_DIR, API_SOCKET_FILE, createClient } from '#src/wire/api/index.ts';
import type { ApiClient, Endpoint, HealthJson, OldHealthJson } from '#src/wire/api/index.ts';

export type Health = HealthJson | OldHealthJson;

export interface Connection {
    readonly client: ApiClient;
    readonly health: Health;
}

export interface Stopping {
    readonly kind: 'stopping';
}

export type Reached = Connection | Stopping | null;

export const isConnection = (reached: Reached): reached is Connection => reached !== null && 'client' in reached;

export interface Locations {
    readonly stateDir: string;
    readonly guiDir: string;
}

export interface ConnectIo {
    readonly locations: Locations;
    readonly exists: (path: string) => boolean;
    readonly read: (path: string) => string | null;
    readonly fetcher?: typeof fetch;
}

type Environment = Readonly<Record<string, string | undefined>>;

const DISCOVERY_FILE = 'api.json';
const DEFAULT_STATE = join('.local', 'state', 'herdr', 'plugins', 'tab-recap');
const DESKTOP_FOLDER = 'desktop';
const HEALTH_TIMEOUT_MS = 2000;

const filled = (value: string | undefined): string | null => (value === undefined || value === '' ? null : value);

export function locationsOf(env: Environment, home: string): Locations {
    const stateDir = filled(env['TAB_RECAP_STATE']) ?? filled(env['HERDR_PLUGIN_STATE_DIR']) ?? join(home, DEFAULT_STATE);
    return { stateDir, guiDir: filled(env['TAB_RECAP_GUI_DIR']) ?? join(stateDir, DESKTOP_FOLDER) };
}

export function readText(path: string): string | null {
    try {
        return readFileSync(path, 'utf8');
    } catch {
        return null;
    }
}

export const systemConnectIo = (locations: Locations): ConnectIo => ({ locations, exists: existsSync, read: readText });

interface Found {
    readonly tcp: Endpoint | null;
    readonly socket: string | null;
}

const NONE: Found = { tcp: null, socket: null };

const fieldOf = (parsed: object, name: string): unknown => Reflect.get(parsed, name);
const textIn = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

function tcpOf(parsed: object): Endpoint | null {
    const port = fieldOf(parsed, 'port');
    const token = textIn(fieldOf(parsed, 'token'));
    return typeof port === 'number' && Number.isInteger(port) && port > 0 && token !== null ? { kind: 'tcp', port, token } : null;
}

function foundIn(raw: string | null): Found {
    try {
        const parsed: unknown = raw === null ? null : JSON.parse(raw);
        return typeof parsed === 'object' && parsed !== null ? { tcp: tcpOf(parsed), socket: textIn(fieldOf(parsed, 'socket')) } : NONE;
    } catch {
        return NONE;
    }
}

export function endpointsOf(io: ConnectIo): readonly Endpoint[] {
    const found = foundIn(io.read(join(io.locations.guiDir, DISCOVERY_FILE)));
    const path = found.socket ?? join(io.locations.stateDir, API_SOCKET_DIR, API_SOCKET_FILE);
    const socket: Endpoint[] = io.exists(path) ? [{ kind: 'socket', path }] : [];
    return found.tcp === null ? socket : [...socket, found.tcp];
}

const STOPPING: Stopping = { kind: 'stopping' };

export async function connect(io: ConnectIo): Promise<Reached> {
    let reached: Reached = null;
    for (const endpoint of endpointsOf(io)) {
        const client = createClient(endpoint, io.fetcher);
        const answer = await client.call<Health>('health', {}, { timeoutMs: HEALTH_TIMEOUT_MS });
        if (answer.kind === 'ok') {
            return { client, health: answer.body };
        }
        if (answer.kind === 'down' ? answer.why === 'dropped' : answer.body.error === 'daemon-stopping') {
            reached = STOPPING;
        }
    }
    return reached;
}
