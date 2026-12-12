import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import type { Server as NetServer } from 'node:net';
import { after, describe, test } from 'node:test';
import type { ApiAnswer, Endpoint } from '#src/wire/api/index.ts';
import { createClient, errorJson } from '#src/wire/api/index.ts';

const TOKEN = 'secret-token-1234';
const LEASE = { tab: 'w1:t1', expiresAt: 5 };

interface Seen {
    readonly method: string;
    readonly target: string;
    readonly token: string | null;
    readonly key: string | null;
    readonly contentType: string | null;
    readonly body: string;
}

const seen: Seen[] = [];
const REQUEST_ID = { 'X-Request-Id': 'req-7' };

const headerOf = (request: IncomingMessage, name: string): string | null => {
    const value = request.headers[name.toLowerCase()];
    return typeof value === 'string' ? value : null;
};

const route = (request: IncomingMessage, response: ServerResponse): void => {
    const path = new URL(request.url ?? '/', 'http://x').pathname;
    const reply = (status: number, body: string): void => {
        response.writeHead(status, REQUEST_ID);
        response.end(body);
    };
    if (path === '/api/v1/health/') {
        reply(200, JSON.stringify({ isOk: true, version: 1, plugin: '3.21.0', pid: 4, startedAt: 1, seq: 0, features: ['tabs'] }));
    } else if (path === '/api/v1/tabs/w1%3At1/lease/') {
        if (request.method === 'DELETE') {
            reply(204, '');
        } else {
            reply(200, JSON.stringify(LEASE));
        }
    } else if (path === '/api/v1/tabs/w1%3At1/_/refresh/') {
        reply(404, JSON.stringify(errorJson('unknown-tab', 'no such tab')));
    } else if (path === '/api/v1/settings/_/open-editor/') {
        reply(502, '<html>nope</html>');
    } else if (path === '/api/v1/daemon/') {
        reply(201, '{"nothing":true}');
    } else {
        reply(200, 'not json at all');
    }
};

function handle(request: IncomingMessage, response: ServerResponse): void {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
        seen.push({ method: request.method ?? '', target: request.url ?? '', token: headerOf(request, 'X-Auth-Token'), key: headerOf(request, 'Idempotency-Key'), contentType: headerOf(request, 'Content-Type'), body: Buffer.concat(chunks).toString('utf8') });
        route(request, response);
    });
}

type HttpServer = ReturnType<typeof createServer>;
const listening = (server: NetServer, where: number | string): Promise<void> => new Promise((resolve) => { server.listen(where, () => { resolve(); }); });
const closing = (server: HttpServer): Promise<void> => new Promise((resolve) => { server.close(() => { resolve(); }); server.closeAllConnections(); });
const portOf = (server: NetServer): number => {
    const address = server.address();
    return typeof address === 'object' && address !== null ? address.port : 0;
};

const dir = mkdtempSync(join(tmpdir(), 'api-client-'));
const socketPath = join(dir, 'api.sock');
const tcpServer = createServer(handle);
const socketServer = createServer(handle);
const dropper = createNetServer((connection) => { connection.destroy(); });
const slowServer = createServer((_request, response) => { setTimeout(() => { response.end(''); }, 300); });
await listening(tcpServer, 0);
await listening(socketServer, socketPath);
await listening(dropper, 0);
await listening(slowServer, 0);
after(async () => {
    await Promise.all([closing(tcpServer), closing(socketServer), closing(slowServer)]);
    dropper.close();
    rmSync(dir, { recursive: true, force: true });
});

const tcp: Endpoint = { kind: 'tcp', port: portOf(tcpServer), token: TOKEN };
const socket: Endpoint = { kind: 'socket', path: socketPath };
const TAB = { tab: 'w1:t1' };

const fetcherThrowing = (code: string): typeof fetch => () => Promise.reject(Object.assign(new TypeError('connect failed'), { code }));
const fetcherAnswering = (response: () => Response): typeof fetch => () => Promise.resolve(response());

describe('the wire client on both listeners', () => {
    for (const [label, endpoint] of [['tcp', tcp], ['unix socket', socket]] as const) {
        test(`${label}: a held lease is ok with the body, the status and the request id`, async () => {
            const result = await createClient(endpoint).call('lease.hold', TAB);
            assert.deepEqual(result, { kind: 'ok', status: 200, body: LEASE, requestId: 'req-7' });
        });

        test(`${label}: a 204 is ok with an empty body`, async () => {
            const result = await createClient(endpoint).call('lease.end', TAB);
            assert.deepEqual(result, { kind: 'ok', status: 204, body: null, requestId: 'req-7' });
        });

        test(`${label}: an error body is refused with its status, its shape and the request id`, async () => {
            const result = await createClient(endpoint).call('tabs.refresh', TAB);
            assert.deepEqual(result, { kind: 'refused', status: 404, body: errorJson('unknown-tab', 'no such tab'), requestId: 'req-7' });
        });

        test(`${label}: an answer that is no error shape is refused as internal`, async () => {
            const result = await createClient(endpoint).call('settings.openEditor', {});
            assert.deepEqual(result.kind === 'refused' ? [result.status, result.body.error] : result.kind, [502, 'internal']);
        });

        test(`${label}: the promised status with a body that is no JSON is refused 500 internal, not dropped`, async () => {
            const result = await createClient(endpoint).call('hosts.list', {});
            assert.deepEqual(result, { kind: 'refused', status: 500, body: errorJson('internal', 'answer is not JSON'), requestId: 'req-7' });
        });

        test(`${label}: a status that the route does not promise is refused, not ok`, async () => {
            const result = await createClient(endpoint).call('daemon.get', {});
            assert.equal(result.kind, 'refused');
        });
    }

    test('tcp sends the token and the socket sends none', async () => {
        seen.length = 0;
        await createClient(tcp).call('lease.hold', TAB);
        await createClient(socket).call('lease.hold', TAB);
        assert.deepEqual(seen.map((each) => each.token), [TOKEN, null]);
    });

    test('the method, the encoded path with its trailing slash, the query, the key and the JSON body go on the wire', async () => {
        seen.length = 0;
        await createClient(socket).call('needs.reply', { tab: 'w1:t1', id: 'n 1' }, { body: { pane: 'p1', text: 'go on' }, idempotencyKey: 'key-1', query: { wait: '3' } });
        assert.deepEqual(seen, [{ method: 'POST', target: '/api/v1/tabs/w1%3At1/needs/n%201/_/reply/?wait=3', token: null, key: 'key-1', contentType: 'application/json', body: '{"pane":"p1","text":"go on"}' }]);
    });

    test('a call with no body sends no content type and no key', async () => {
        seen.length = 0;
        await createClient(tcp).call('lease.hold', TAB);
        assert.deepEqual(seen.map((each) => [each.contentType, each.key]), [[null, null]]);
    });

    test('health answers the new body, and the old one, and null when nothing answers', async () => {
        const fresh = await createClient(tcp).health();
        assert.equal(fresh !== null && 'features' in fresh && fresh.features[0], 'tabs');
        const old = await createClient(socket, fetcherAnswering(() => Response.json({ ok: true }))).health();
        assert.deepEqual(old, { ok: true });
        assert.equal(await createClient({ kind: 'socket', path: join(dir, 'gone.sock') }).health(), null);
        assert.equal(await createClient(socket, fetcherAnswering(() => new Response('{}', { status: 503 }))).health(), null);
    });
});

const down = (result: ApiAnswer<unknown>): string => (result.kind === 'down' ? result.why : result.kind);

describe('the wire client when nothing answers', () => {
    test('a socket file that does not exist is down no-daemon', async () => {
        assert.equal(down(await createClient({ kind: 'socket', path: join(dir, 'gone.sock') }).call('daemon.get', {})), 'no-daemon');
    });

    test('a tcp port that refuses is down no-daemon', async () => {
        const free = createServer(handle);
        await listening(free, 0);
        const port = portOf(free);
        await closing(free);
        assert.equal(down(await createClient({ kind: 'tcp', port, token: TOKEN }).call('daemon.get', {})), 'no-daemon');
    });

    test('ENOENT and ECONNREFUSED from a fake fetcher are no-daemon', async () => {
        for (const code of ['ENOENT', 'ECONNREFUSED']) {
            assert.equal(down(await createClient(tcp, fetcherThrowing(code)).call('daemon.get', {})), 'no-daemon');
        }
    });

    test('a connection that closes before it answers is down dropped', async () => {
        const result = await createClient({ kind: 'tcp', port: portOf(dropper), token: TOKEN }).call('daemon.get', {});
        assert.equal(down(result), 'dropped');
    });

    test('a reset, an unknown failure, a caller abort and a timeout are down dropped', async () => {
        assert.equal(down(await createClient(tcp, fetcherThrowing('ECONNRESET')).call('daemon.get', {})), 'dropped');
        assert.equal(down(await createClient(tcp, () => Promise.reject(new Error('odd'))).call('daemon.get', {})), 'dropped');
        assert.equal(down(await createClient(tcp, () => Promise.reject('not an error')).call('daemon.get', {})), 'dropped');
        const stop = new AbortController();
        stop.abort();
        assert.equal(down(await createClient(tcp).call('daemon.get', {}, { signal: stop.signal })), 'dropped');
        const result = await createClient({ kind: 'tcp', port: portOf(slowServer), token: TOKEN }).call('daemon.get', {}, { timeoutMs: 30 });
        assert.equal(down(result), 'dropped');
    });

    test('a body that breaks off mid-answer is down dropped', async () => {
        const broken = fetcherAnswering(() => new Response(new ReadableStream({ start(controller): void { controller.error(new Error('cut')); } }), { status: 200 }));
        assert.equal(down(await createClient(tcp, broken).call('lease.hold', TAB)), 'dropped');
    });
});

describe('the wire client keeps what it must not leak and what it must not send', () => {
    test('a missing path parameter is refused as validation and nothing is sent', async () => {
        let sent = 0;
        const counting: typeof fetch = () => {
            sent += 1;
            return Promise.resolve(new Response('{}'));
        };
        const result = await createClient(tcp, counting).call('tabs.get', {});
        assert.equal(sent, 0);
        assert.deepEqual(result, { kind: 'refused', status: 400, body: errorJson('validation', 'a path parameter is missing', { tab: ['is required'] }), requestId: '' });
    });

    test('the token appears in no answer, refused, ok or down', async () => {
        const answers = [
            await createClient(tcp).call('tabs.refresh', TAB),
            await createClient(tcp).call('lease.hold', TAB),
            await createClient(tcp, fetcherThrowing('ECONNRESET')).call('lease.hold', TAB),
            await createClient(tcp).call('tabs.get', {}),
        ];
        assert.ok(answers.every((each) => !JSON.stringify(each).includes(TOKEN)));
    });
});
