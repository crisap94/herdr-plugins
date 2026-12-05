import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { renderRelayScript } from '#src/adapters/agent/relay-script.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { AGENT_MCP_PATH } from '#src/wire/agent/contract.ts';

export interface Posted {
    readonly path: string | undefined;
    readonly method: string | undefined;
    readonly body: unknown;
}

export type Daemon = 'down' | 'hang' | 'html' | 'status-500' | ((posted: Posted) => object);

interface RelayModule {
    readonly runRelay: (options: { stdin: PassThrough; stdout: { write: (text: string) => void }; env: Record<string, string>; socketPath: string }) => Promise<void>;
}

export interface RelayWorld {
    readonly posted: Posted[];
    readonly talk: (lines: readonly unknown[], env?: Record<string, string>) => Promise<readonly Record<string, unknown>[]>;
    readonly close: () => Promise<void>;
}

const bodyOf = (request: IncomingMessage): Promise<unknown> => new Promise((resolve) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
        try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
            resolve(null);
        }
    });
});

function answerWith(daemon: Exclude<Daemon, 'down'>, posted: Posted, response: ServerResponse): void {
    if (daemon === 'hang') return;
    if (daemon === 'html') {
        response.writeHead(200, { 'content-type': 'text/html' }).end('<html>no</html>');
        return;
    }
    if (daemon === 'status-500') {
        response.writeHead(500).end('{"kind":"result","text":"boom","isError":true}');
        return;
    }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(daemon(posted)));
}

function listening(daemon: Exclude<Daemon, 'down'>, socketPath: string, posted: Posted[], sockets: Set<{ destroy: () => void }>): Promise<Server> {
    const server = createServer((request, response) => {
        void (async (): Promise<void> => {
            const entry = { path: request.url, method: request.method, body: await bodyOf(request) };
            posted.push(entry);
            answerWith(daemon, entry, response);
        })();
    });
    server.on('connection', (socket) => { sockets.add(socket); });
    return new Promise((resolve) => { server.listen(socketPath, () => { resolve(server); }); });
}

async function loadRelay(folder: string, socketPath: string, timeoutMs: number | null): Promise<RelayModule> {
    const rendered: string = renderRelayScript(fsPathOf(socketPath));
    const text = timeoutMs === null ? rendered : rendered.replace('"timeoutMs":60000', `"timeoutMs":${timeoutMs}`);
    const file = join(folder, 'agent-mcp.mjs');
    writeFileSync(file, text);
    const loaded: unknown = await import(pathToFileURL(file).href);
    return loaded as RelayModule;
}

export async function relayWorld(daemon: Daemon, options: { readonly timeoutMs?: number } = {}): Promise<RelayWorld> {
    const folder = mkdtempSync(join(tmpdir(), 'agent-relay-'));
    const socketPath = join(folder, 'agent.sock');
    const posted: Posted[] = [];
    const sockets = new Set<{ destroy: () => void }>();
    const server = daemon === 'down' ? null : await listening(daemon, socketPath, posted, sockets);
    const relay = await loadRelay(folder, socketPath, options.timeoutMs ?? null);
    return {
        posted,
        talk: async (lines, env = {}) => {
            const stdin = new PassThrough();
            const written: string[] = [];
            const done = relay.runRelay({ stdin, stdout: { write: (text) => { written.push(text); } }, env, socketPath });
            for (const line of lines) stdin.write(`${typeof line === 'string' ? line : JSON.stringify(line)}\n`);
            stdin.end();
            await done;
            return written.join('').split('\n').filter((line) => line !== '').map((line) => JSON.parse(line) as Record<string, unknown>);
        },
        close: async () => {
            for (const socket of sockets) socket.destroy();
            await new Promise<void>((resolve) => { if (server === null) resolve(); else server.close(() => { resolve(); }); });
            rmSync(folder, { recursive: true, force: true });
        },
    };
}

export const ROUTE = AGENT_MCP_PATH;
