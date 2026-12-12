import { request, type IncomingHttpHeaders } from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { must } from '@stateforge-labs/session-ledger';
import type { ApiContext } from '#src/adapters/api/call.ts';
import { DesktopApi } from '#src/adapters/api/server.ts';
import { DaemonBus } from '#src/adapters/api/bus.ts';
import { OpenLeases } from '#src/adapters/desktop/lease.ts';
import { parseDirectory, type Directory } from '@stateforge-labs/session-ledger';
import { instant } from '@stateforge-labs/session-ledger';

export interface Reply {
    readonly status: number;
    readonly headers: IncomingHttpHeaders;
    readonly text: string;
}

export interface Rig {
    readonly dir: Directory;
    readonly bus: DaemonBus;
    readonly leases: OpenLeases;
    readonly api: DesktopApi;
    readonly clock: { at: number };
    readonly port: number;
    readonly token: string;
}

export interface Options {
    readonly token?: string | null;
    readonly host?: string;
    readonly body?: string;
    readonly signal?: AbortSignal;
    readonly headers?: Readonly<Record<string, string>>;
}

export async function startRig(extra: Partial<ApiContext> = {}): Promise<Rig> {
    const dir = must(parseDirectory(mkdtempSync(join(tmpdir(), 'desktop-api-'))));
    const clock = { at: 1000 };
    const now = (): ReturnType<typeof instant> => instant(clock.at);
    const bus = new DaemonBus(now);
    const leases = new OpenLeases(now);
    const api = new DesktopApi({ dir, bus, leases, now, ...extra }, () => undefined);
    const started = await api.listen();
    if (started.kind === 'err') { throw new Error(started.error); }
    const found = JSON.parse(readFileSync(join(dir, 'api.json'), 'utf8'));
    return { dir, bus, leases, api, clock, port: found.port, token: found.token };
}

export function call(rig: Rig, method: string, path: string, options: Options = {}): Promise<Reply> {
    return new Promise((resolve, reject) => {
        const token = options.token === undefined ? rig.token : options.token;
        const headers: Record<string, string> = { host: options.host ?? `127.0.0.1:${rig.port}` };
        if (token !== null) { headers['x-auth-token'] = token; }
        for (const [name, value] of Object.entries(options.headers ?? {})) { headers[name] = value; }
        if (options.body !== undefined) { headers['content-length'] = String(Buffer.byteLength(options.body)); }
        const sent = request({ host: '127.0.0.1', port: rig.port, method, path, headers, agent: false, ...(options.signal === undefined ? {} : { signal: options.signal }) }, (response) => {
            const chunks: Buffer[] = [];
            response.on('data', (chunk: Buffer) => chunks.push(chunk));
            response.on('end', () => { resolve({ status: response.statusCode ?? 0, headers: response.headers, text: Buffer.concat(chunks).toString('utf8') }); });
        });
        sent.on('error', reject);
        sent.end(options.body);
    });
}

export const json = (reply: Reply): unknown => JSON.parse(reply.text);

export function publishIndex(rig: Rig, tabs: readonly string[]): void {
    writeFileSync(join(rig.dir, 'index.json'), JSON.stringify({ version: 1, tabs: tabs.map((tab) => ({ tab })) }));
}
