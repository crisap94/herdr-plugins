import { chmod, mkdir, stat, unlink } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { dirname } from 'node:path';
import { err, must, ok, parseCount, parseText, type Count, type Result, type Text } from '@stateforge-labs/session-ledger';
import { IDLE_TIMEOUT_SECONDS } from '#src/wire/api/index.ts';
import { claimSocket } from '#src/wire/socket-claim.ts';
import { API_HOST } from './constants.ts';
import type { ListenerKind } from './call.ts';
import type { Router } from './router.ts';

export type SocketStart =
    | { readonly kind: 'listening'; readonly release: () => Promise<void> }
    | { readonly kind: 'skipped'; readonly why: Text };

const OWNER_ONLY_FOLDER = 0o700;
const OWNER_ONLY_SOCKET = 0o600;
const IDLE_MS = IDLE_TIMEOUT_SECONDS * 1000;

export function newServer(router: Router, listener: ListenerKind): Server {
    const server = createServer((request: IncomingMessage, response: ServerResponse) => { void router(request, response, listener); });
    server.setTimeout(IDLE_MS);
    return server;
}

export function shut(server: Server): void {
    if (server.listening) { server.close(); }
    server.closeIdleConnections();
    setImmediate(() => { server.closeAllConnections(); });
}

export function listenTcp(server: Server): Promise<Result<Count, Text>> {
    return new Promise((resolve) => {
        server.once('error', (error: Error) => { resolve(err(must(parseText(error.message)))); });
        server.listen(0, API_HOST, () => {
            const address = server.address();
            resolve(ok(must(parseCount(typeof address === 'object' && address !== null ? address.port : 0))));
        });
    });
}

async function prepared(path: Text, max: Count): Promise<Text | null> {
    try {
        await mkdir(dirname(path), { recursive: true, mode: OWNER_ONLY_FOLDER });
        await chmod(dirname(path), OWNER_ONLY_FOLDER);
    } catch (error) {
        return must(parseText(`folder not ready: ${error instanceof Error ? error.message : String(error)}`));
    }
    const claim = await claimSocket(path, { max });
    if (claim.kind === 'free') { return null; }
    if (claim.kind === 'too-long') { return must(parseText(`path too long (${claim.bytes} bytes, the limit is ${max})`)); }
    return must(parseText(claim.kind === 'live' ? 'another daemon holds it' : claim.detail));
}

function bind(server: Server, path: Text): Promise<Error | null> {
    return new Promise((resolve) => {
        server.once('error', resolve);
        server.listen(path, () => { resolve(null); });
    });
}

export async function listenSocket(server: Server, path: Text, max: Count): Promise<SocketStart> {
    const refusal = await prepared(path, max);
    if (refusal !== null) { return { kind: 'skipped', why: refusal }; }
    const failure = await bind(server, path);
    if (failure !== null) { return { kind: 'skipped', why: must(parseText(failure.message)) }; }
    try {
        await chmod(path, OWNER_ONLY_SOCKET);
        const { ino } = await stat(path);
        return {
            kind: 'listening',
            release: async (): Promise<void> => {
                const left = await stat(path).catch(() => null);
                if (left !== null && left.ino === ino) { await unlink(path).catch(() => undefined); }
            },
        };
    } catch (error) {
        shut(server);
        return { kind: 'skipped', why: must(parseText(error instanceof Error ? error.message : String(error))) };
    }
}
