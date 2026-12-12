import { request } from 'node:http';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { ApiContext } from '#src/adapters/api/call.ts';
import type { DaemonEvents } from '#src/ports/daemon-events.ts';
import type { DaemonApiPort } from '#src/ports/daemon-commands.ts';
import type { Feature } from '#src/wire/api/index.ts';
import { fakeDaemonCommands, type FakeDaemonCommands } from '../fakes/daemon-commands.ts';
import { startRig } from '../desktop-api-support.ts';

export type Listener = 'tcp' | 'socket';

export interface WorldCallOptions {
    readonly body?: string | object;
    readonly headers?: Readonly<Record<string, string>>;
    readonly token?: string | null;
    readonly host?: string;
    readonly signal?: AbortSignal;
}

export interface WorldReply {
    readonly status: number;
    readonly headers: Readonly<Record<string, string>>;
    readonly text: string;
    json(): unknown;
}

export interface WorldOptions {
    readonly commands?: Partial<DaemonApiPort>;
    readonly context?: Partial<ApiContext>;
    readonly groups?: readonly (Feature | 'health')[];
}

export interface ApiWorld {
    readonly dir: string;
    readonly bus: DaemonEvents;
    readonly commands: FakeDaemonCommands;
    readonly clock: { at: number };
    readonly tcp: { readonly port: number; readonly token: string };
    readonly socket: string | null;
    readonly listeners: readonly Listener[];
    call(listener: Listener, method: string, path: string, options?: WorldCallOptions): Promise<WorldReply>;
    close(): Promise<void>;
}

const flat = (headers: Readonly<Record<string, string | string[] | undefined>>): Readonly<Record<string, string>> => {
    const out: Record<string, string> = {};
    for (const [name, value] of Object.entries(headers)) {
        if (value !== undefined) { out[name] = Array.isArray(value) ? value.join(', ') : value; }
    }
    return out;
};

function bodyText(body: string | object | undefined): string | undefined {
    if (body === undefined || typeof body === 'string') { return body; }
    return JSON.stringify(body);
}

type Target = { readonly port: number } | { readonly socketPath: string };

function headersOf(target: Target, path: string, token: string | null, options: WorldCallOptions, body: string | undefined): Record<string, string> {
    const headers: Record<string, string> = { host: options.host ?? ('port' in target ? `127.0.0.1:${target.port}` : 'localhost') };
    if (body !== undefined) { headers['content-length'] = String(Buffer.byteLength(body)); headers['content-type'] = 'application/json'; }
    if (token !== null) { headers[path.startsWith('/api/') ? 'x-auth-token' : 'authorization'] = path.startsWith('/api/') ? token : `Bearer ${token}`; }
    return { ...headers, ...options.headers };
}

function send(target: Target, token: string | null, method: string, path: string, options: WorldCallOptions): Promise<WorldReply> {
    return new Promise((resolve, reject) => {
        const body = bodyText(options.body);
        const where = 'port' in target ? { host: '127.0.0.1', port: target.port } : { socketPath: target.socketPath };
        const sent = request({ ...where, method, path, headers: headersOf(target, path, token, options, body), agent: false, ...(options.signal === undefined ? {} : { signal: options.signal }) }, (response) => {
            const chunks: Buffer[] = [];
            response.on('data', (chunk: Buffer) => chunks.push(chunk));
            response.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf8');
                resolve({ status: response.statusCode ?? 0, headers: flat(response.headers), text, json: (): unknown => JSON.parse(text) });
            });
        });
        sent.on('error', reject);
        sent.end(body);
    });
}

function socketOf(dir: string): string | null {
    const found: unknown = JSON.parse(readFileSync(join(dir, 'api.json'), 'utf8'));
    return typeof found === 'object' && found !== null && 'socket' in found && typeof found.socket === 'string' ? found.socket : null;
}

export async function apiWorld(options: WorldOptions = {}): Promise<ApiWorld> {
    const commands = fakeDaemonCommands(options.commands);
    const groups = options.groups === undefined ? {} : { groups: options.groups };
    const rig = await startRig({ commands, ...groups, ...options.context });
    const socket = socketOf(rig.dir);
    const listeners: readonly Listener[] = socket === null ? ['tcp'] : ['tcp', 'socket'];
    return {
        dir: rig.dir,
        bus: rig.bus,
        commands,
        clock: rig.clock,
        tcp: { port: rig.port, token: rig.token },
        socket,
        listeners,
        call: (listener, method, path, extra = {}): Promise<WorldReply> => {
            if (listener === 'socket') { return socket === null ? Promise.reject(new Error('the socket listener is not served')) : send({ socketPath: socket }, null, method, path, extra); }
            return send({ port: rig.port }, extra.token === undefined ? rig.token : extra.token, method, path, extra);
        },
        close: async (): Promise<void> => {
            rig.api.close();
            rmSync(rig.dir, { recursive: true, force: true });
        },
    };
}
