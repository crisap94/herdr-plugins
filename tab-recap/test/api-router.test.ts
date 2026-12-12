import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, statSync, writeFileSync, rmSync } from 'node:fs';
import { get } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DaemonBus } from '#src/adapters/api/bus.ts';
import { DesktopApi } from '#src/adapters/api/server.ts';
import { OpenLeases } from '#src/adapters/desktop/lease.ts';
import { must, parseCount, parseDirectory, parseText, instant, type NonEmptyText } from '@stateforge-labs/session-ledger';
import { startHooks } from '#src/adapters/hooks/start.ts';
import { parseVersion } from '#src/daemon/slots.ts';
import { parseSocketPath, startViewServer } from '#src/daemon/view/server.ts';
import { socketPathMax } from '#src/host/bun-host.mjs';
import { DEFAULT_TEXTS } from '#src/wire/view/protocol.ts';
import { apiWorld, type ApiWorld, type Listener, type WorldReply } from '#test/support/api-world.ts';

const LISTENERS: readonly Listener[] = ['tcp', 'socket'];
const DOC = JSON.stringify({ version: 2, lanes: [{ terminal: 'p1', machine: 'other' }, { terminal: 'p2' }] });

interface Row {
    readonly name: string;
    readonly method: string;
    readonly path: string;
    readonly body?: object;
    readonly status: number;
    readonly check?: (reply: WorldReply) => void;
}

const field = (value: unknown, key: string): unknown => (typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined);

const seeded = async (): Promise<ApiWorld> => {
    const world = await apiWorld();
    writeFileSync(join(world.dir, 'index.json'), JSON.stringify({ version: 1, tabs: [{ tab: 'tab-1', name: 'one', status: 'idle', at: 5, lanes: [] }] }));
    writeFileSync(join(world.dir, 'tab-1.json'), DOC);
    return world;
};

const ROWS: readonly Row[] = [
    { name: 'health', method: 'GET', path: '/api/v1/health/', status: 200, check: (reply) => {
        const body = reply.json();
        assert.equal(field(body, 'isOk'), true);
        assert.equal(field(body, 'version'), 1);
        assert.equal(typeof field(body, 'plugin'), 'string');
        assert.equal(typeof field(body, 'pid'), 'number');
        assert.deepEqual(field(body, 'features'), ['tabs', 'lease', 'columns', 'needs', 'events']);
    } },
    { name: 'tabs.list', method: 'GET', path: '/api/v1/tabs/', status: 200, check: (reply) => {
        assert.deepEqual(field(reply.json(), 'results'), [{ tab: 'tab-1', name: 'one', status: 'idle', at: 5, lanes: [], id: 'tab-1', url: '/api/v1/tabs/tab-1/', host: 'desktop', isColumnHidden: false, updatedAt: 5 }]);
    } },
    { name: 'tabs.get passes the machine field through', method: 'GET', path: '/api/v1/tabs/tab-1/', status: 200, check: (reply) => { assert.equal(reply.text, DOC); } },
    { name: 'tabs.get of an unknown tab', method: 'GET', path: '/api/v1/tabs/tab-9/', status: 404, check: (reply) => { assert.equal(field(reply.json(), 'code'), 404002); } },
    { name: 'tabs.refresh', method: 'POST', path: '/api/v1/tabs/tab-1/_/refresh/', status: 202, check: (reply) => { assert.deepEqual(reply.json(), { tab: 'tab-1', isQueued: true }); } },
    { name: 'lease.hold', method: 'POST', path: '/api/v1/tabs/tab-1/lease/', status: 200, check: (reply) => { assert.deepEqual(reply.json(), { tab: 'tab-1', expiresAt: 61_000 }); } },
    { name: 'lease.end', method: 'DELETE', path: '/api/v1/tabs/tab-1/lease/', status: 204, check: (reply) => { assert.equal(reply.text, ''); } },
    { name: 'needs.answer', method: 'POST', path: '/api/v1/tabs/tab-1/needs/need-1/_/answer/', status: 200, check: (reply) => { assert.deepEqual(reply.json(), { id: 'need-1', tab: 'tab-1', isOpen: false }); } },
    { name: 'events.list', method: 'GET', path: '/api/v1/events/?since=0&wait=0', status: 200, check: (reply) => {
        assert.deepEqual([field(reply.json(), 'results'), field(reply.json(), 'seq'), field(reply.json(), 'isReset')], [[], 0, false]);
        assert.equal(typeof field(reply.json(), 'epoch'), 'number');
    } },
    { name: 'events.list with a bad wait', method: 'GET', path: '/api/v1/events/?wait=x', status: 400, check: (reply) => { assert.equal(field(reply.json(), 'code'), 400001); } },
    { name: 'needs.reply without the desktop engine', method: 'POST', path: '/api/v1/tabs/tab-1/needs/need-1/_/reply/', body: { pane: 'p1', text: 'go' }, status: 503, check: (reply) => { assert.equal(field(reply.json(), 'code'), 503001); } },
    { name: 'needs.reply with a bad body', method: 'POST', path: '/api/v1/tabs/tab-1/needs/need-1/_/reply/', body: {}, status: 400, check: (reply) => { assert.deepEqual(field(field(reply.json(), 'detail'), 'pane'), ['is required']); } },
    { name: 'compactions.preview without the desktop engine', method: 'POST', path: '/api/v1/compactions/_/preview/', body: { tab: 'tab-1', pane: 'p1' }, status: 503, check: (reply) => { assert.equal(field(reply.json(), 'code'), 503001); } },
    { name: 'compactions.preview of an unknown tab', method: 'POST', path: '/api/v1/compactions/_/preview/', body: { tab: 'tab-9', pane: 'p1' }, status: 404, check: (reply) => { assert.equal(field(reply.json(), 'code'), 404002); } },
    { name: 'handoffs.preview without the desktop engine', method: 'POST', path: '/api/v1/handoffs/_/preview/', body: { tab: 'tab-1', from: 'p1' }, status: 503, check: (reply) => { assert.equal(field(reply.json(), 'code'), 503001); } },
];

test('the router serves every route on both listeners with the same answer, id and cache header', async () => {
    const world = await seeded();
    try {
        assert.deepEqual(world.listeners, LISTENERS);
        for (const listener of LISTENERS) {
            for (const row of ROWS) {
                const reply = await world.call(listener, row.method, row.path, row.body === undefined ? {} : { body: row.body });
                assert.equal(reply.status, row.status, `${listener} ${row.name}`);
                assert.ok((reply.headers['x-request-id'] ?? '') !== '', `${listener} ${row.name} X-Request-Id`);
                assert.equal(reply.headers['cache-control'], 'no-store', `${listener} ${row.name} Cache-Control`);
                row.check?.(reply);
            }
        }
    } finally { await world.close(); }
});

test('a request id the client sends comes back, and a bad one is replaced', async () => {
    const world = await seeded();
    try {
        for (const listener of LISTENERS) {
            const kept = await world.call(listener, 'GET', '/api/v1/health/', { headers: { 'x-request-id': 'req-42' } });
            assert.equal(kept.headers['x-request-id'], 'req-42');
            const made = await world.call(listener, 'GET', '/api/v1/health/', { headers: { 'x-request-id': 'has a space' } });
            assert.match(made.headers['x-request-id'] ?? '', /^[0-9a-f-]{36}$/u);
            const failed = await world.call(listener, 'GET', '/api/v1/nothing/', { headers: { 'x-request-id': 'req-43' } });
            assert.equal(failed.headers['x-request-id'], 'req-43');
        }
    } finally { await world.close(); }
});

test('a path with and without the trailing slash reaches the same route', async () => {
    const world = await seeded();
    try {
        for (const listener of LISTENERS) {
            const slash = await world.call(listener, 'GET', '/api/v1/tabs/tab-1/');
            const bare = await world.call(listener, 'GET', '/api/v1/tabs/tab-1');
            assert.deepEqual([bare.status, bare.text], [slash.status, slash.text]);
            assert.equal((await world.call(listener, 'GET', '/api/v1/tabs')).status, 200);
        }
    } finally { await world.close(); }
});

test('no route is 404001 and a wrong method is 405001 with an Allow header, in the error shape', async () => {
    const world = await seeded();
    try {
        for (const listener of LISTENERS) {
            const missing = await world.call(listener, 'GET', '/api/v1/nothing/');
            assert.deepEqual([missing.status, field(missing.json(), 'code'), field(missing.json(), 'error')], [404, 404001, 'not-found']);
            assert.equal(typeof field(missing.json(), 'message'), 'string');
            const wrong = await world.call(listener, 'DELETE', '/api/v1/tabs/');
            assert.deepEqual([wrong.status, field(wrong.json(), 'code')], [405, 405001]);
            assert.equal(wrong.headers['allow'], 'GET');
        }
    } finally { await world.close(); }
});

test('a body must be JSON (415001), parse (400002) and fit 64 KiB (413001)', async () => {
    const world = await seeded();
    try {
        const refresh = '/api/v1/tabs/tab-1/_/refresh/';
        for (const listener of LISTENERS) {
            const text = await world.call(listener, 'POST', refresh, { body: '{}', headers: { 'content-type': 'text/plain' } });
            assert.deepEqual([text.status, field(text.json(), 'code')], [415, 415001]);
            const broken = await world.call(listener, 'POST', refresh, { body: '{nope' });
            assert.deepEqual([broken.status, field(broken.json(), 'code')], [400, 400002]);
            const fine = await world.call(listener, 'POST', refresh, { body: '{}' });
            assert.equal(fine.status, 202);
            const big = await world.call(listener, 'POST', refresh, { body: JSON.stringify({ text: 'x'.repeat(70_000) }) });
            assert.deepEqual([big.status, field(big.json(), 'code')], [413, 413001]);
        }
    } finally { await world.close(); }
});

test('on TCP the Host is checked before the token (403001 then 401001); the socket needs neither', async () => {
    const world = await seeded();
    try {
        const both = await world.call('tcp', 'GET', '/api/v1/tabs/', { host: 'evil.example:80', token: 'wrong' });
        assert.deepEqual([both.status, field(both.json(), 'code')], [403, 403001]);
        const missing = await world.call('tcp', 'GET', '/api/v1/tabs/', { token: null });
        assert.deepEqual([missing.status, field(missing.json(), 'code')], [401, 401001]);
        assert.equal((await world.call('tcp', 'GET', '/api/v1/tabs/', { token: 'wrong' })).status, 401);
        assert.equal((await world.call('tcp', 'GET', '/api/v1/tabs/', { token: null, headers: { authorization: `Bearer ${world.tcp.token}` } })).status, 401);
        const health = await world.call('tcp', 'GET', '/api/v1/health/', { token: null });
        assert.equal(health.status, 200);
        assert.ok(!health.text.includes(world.tcp.token));
        assert.equal((await world.call('tcp', 'GET', '/api/v1/health/', { token: null, host: 'evil.example:80' })).status, 403);
        assert.equal((await world.call('socket', 'GET', '/api/v1/tabs/', { host: 'evil.example:80' })).status, 200);
        assert.equal((await world.call('tcp', 'GET', '/v1/index', { headers: { 'x-auth-token': world.tcp.token }, token: null })).status, 401);
    } finally { await world.close(); }
});

test('the old /v1 routes keep their old shapes on both listeners', async () => {
    const world = await seeded();
    try {
        for (const listener of LISTENERS) {
            const index = await world.call(listener, 'GET', '/v1/index', { token: world.tcp.token });
            assert.equal(index.status, 200);
            const health = await world.call(listener, 'GET', '/v1/health');
            assert.deepEqual(Object.keys(health.json() as object).toSorted(), ['ok', 'pid', 'seq', 'startedAt', 'version']);
            const missing = await world.call(listener, 'GET', '/v1/tabs/tab-9');
            assert.deepEqual(missing.json(), { error: 'unknown-tab' });
        }
        assert.deepEqual((await world.call('tcp', 'GET', '/v1/index', { token: null })).json(), { error: 'unauthorized' });
    } finally { await world.close(); }
});

test('the socket is 0600 in a 0700 folder, named in api.json, and removed when the API stops', async () => {
    const world = await seeded();
    const socket = world.socket ?? '';
    assert.ok(socket !== '');
    assert.equal(statSync(socket).mode & 0o777, 0o600);
    assert.equal(statSync(join(socket, '..')).mode & 0o777, 0o700);
    assert.equal(JSON.parse(readFileSync(join(world.dir, 'api.json'), 'utf8')).socket, socket);
    await world.close();
    for (let n = 0; n < 50 && existsSync(socket); n += 1) { await new Promise((resolve) => setTimeout(resolve, 20)); }
    assert.equal(existsSync(socket), false);
});

const now = (): ReturnType<typeof instant> => instant(1);

function standalone(dir: string, socketPath: string, socketMax?: number): { api: DesktopApi; lines: string[] } {
    const lines: string[] = [];
    const context = { dir: must(parseDirectory(dir)), bus: new DaemonBus(now), leases: new OpenLeases(now), requests: { request: (): void => undefined }, now };
    const api = new DesktopApi(context, (line: NonEmptyText) => { lines.push(line); }, { socketPath: must(parseText(socketPath)), ...(socketMax === undefined ? {} : { socketMax: must(parseCount(socketMax)) }) });
    return { api, lines };
}

test('a socket path past the limit leaves the socket out: TCP only, no socket in api.json, a line in the log', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'api-long-'));
    const { api, lines } = standalone(dir, join(dir, 'x'.repeat(110), 'api.sock'));
    try {
        assert.equal((await api.listen()).kind, 'ok');
        assert.equal('socket' in JSON.parse(readFileSync(join(dir, 'api.json'), 'utf8')), false);
        assert.ok(lines.some((line) => line.includes('too long')));
    } finally { api.close(); rmSync(dir, { recursive: true, force: true }); }
    const other = mkdtempSync(join(tmpdir(), 'api-limit-'));
    const small = standalone(other, join(other, 'api', 'api.sock'), 20);
    try {
        assert.equal((await small.api.listen()).kind, 'ok');
        assert.equal('socket' in JSON.parse(readFileSync(join(other, 'api.json'), 'utf8')), false);
    } finally { small.api.close(); rmSync(other, { recursive: true, force: true }); }
});

const statusOver = (socketPath: string): Promise<number> => new Promise((resolve, reject) => {
    const sent = get({ socketPath, path: '/api/v1/health/', agent: false }, (response) => { resolve(response.statusCode ?? 0); response.resume(); });
    sent.on('error', reject);
});

const listening = (path: string): Promise<ReturnType<typeof createServer>> => new Promise((resolve) => {
    const holder = createServer();
    holder.listen(path, () => { resolve(holder); });
});

test('a stale socket file is replaced', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'api-stale-'));
    const path = join(dir, 'api', 'api.sock');
    const holder = await listening(join(dir, 'held.sock'));
    mkdirSync(join(dir, 'api'));
    renameSync(join(dir, 'held.sock'), path);
    holder.close();
    assert.equal(existsSync(path), true);
    const api = standalone(dir, path);
    try {
        assert.equal((await api.api.listen()).kind, 'ok');
        assert.equal(JSON.parse(readFileSync(join(dir, 'api.json'), 'utf8')).socket, path);
        assert.equal(await statusOver(path), 200);
    } finally { api.api.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('a socket that another process still serves is left alone: TCP only', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'api-live-'));
    const path = join(dir, 'api', 'api.sock');
    mkdirSync(join(dir, 'api'));
    const holder = await listening(path);
    const api = standalone(dir, path);
    try {
        assert.equal((await api.api.listen()).kind, 'ok');
        assert.equal('socket' in JSON.parse(readFileSync(join(dir, 'api.json'), 'utf8')), false);
        assert.ok(api.lines.some((line) => line.includes('another daemon holds it')));
    } finally { api.api.close(); holder.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('the path limit is 103 bytes on macOS and 107 on Linux, and view.sock and hooks.sock refuse a longer path', async () => {
    assert.equal(socketPathMax('macos'), 103);
    assert.equal(socketPathMax('linux'), 107);
    const dir = mkdtempSync(join(tmpdir(), 'api-limits-'));
    const lines: string[] = [];
    try {
        const view = await startViewServer({
            socketPath: parseSocketPath(join(dir, 'view', 'view.sock')),
            frames: { lines: (): never => { throw new Error('no frame is drawn'); } },
            intents: () => undefined,
            texts: () => DEFAULT_TEXTS,
            version: parseVersion('1.0.0'),
            log: (line) => { lines.push(line); },
            socketMax: must(parseCount(20)),
        });
        assert.equal(view, null);
        const hooks = await startHooks({ root: dir, log: (line: string) => { lines.push(line); } } as never, null, must(parseCount(20)));
        await hooks.stop();
        assert.equal(lines.filter((line) => line.includes('too long')).length, 2);
        assert.equal(existsSync(join(dir, 'view')) || existsSync(join(dir, 'hooks')), false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
});

async function logged(run: (port: number, token: string) => Promise<void>): Promise<readonly string[]> {
    const dir = mkdtempSync(join(tmpdir(), 'api-log-'));
    const { api, lines } = standalone(dir, join(dir, 'api', 'api.sock'));
    try {
        await api.listen();
        const found = JSON.parse(readFileSync(join(dir, 'api.json'), 'utf8'));
        await run(found.port, found.token);
        await new Promise((resolve) => setTimeout(resolve, 100));
        return lines;
    } finally { api.close(); rmSync(dir, { recursive: true, force: true }); }
}

test('the access log holds the method, the path and the request id, never a token, an Authorization value, a query or a body', async () => {
    const lines = await logged(async (port, token) => {
        const base = `http://127.0.0.1:${port}`;
        await fetch(`${base}/v1/tabs/tab-1/needs/n1/reply?pane=p1&text=SECRETQUERY`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: '{"secret":"SECRETBODY"}' });
        await fetch(`${base}/api/v1/tabs/tab-1/_/refresh/`, { method: 'POST', headers: { 'x-auth-token': token, 'content-type': 'application/json' }, body: '{"secret":"SECRETBODY"}' });
        await fetch(`${base}/api/v1/tabs/`, { headers: { 'x-auth-token': 'wrong-token-value' } });
    });
    assert.equal(lines.length, 3);
    assert.ok(lines[1]?.includes('POST /api/v1/tabs/tab-1/_/refresh/ '));
    for (const line of lines) {
        for (const secret of ['SECRETQUERY', 'SECRETBODY', 'Bearer', 'wrong-token-value', 'x-auth-token']) { assert.ok(!line.includes(secret), `${secret} in ${line}`); }
        assert.match(line, / [0-9a-f-]{36} tcp$/u);
    }
    assert.ok(lines.every((line) => !/[0-9a-f]{64}/u.test(line)));
});

test('open health and an events answer with nothing new leave no access-log line; a refused health and a refused events call do', async () => {
    const lines = await logged(async (port, token) => {
        const base = `http://127.0.0.1:${port}`;
        await fetch(`${base}/api/v1/health/`);
        await fetch(`${base}/v1/health`);
        await fetch(`${base}/api/v1/events/?since=0&wait=0`, { headers: { 'x-auth-token': token } });
        await fetch(`${base}/v1/events?since=0&wait=0`, { headers: { authorization: `Bearer ${token}` } });
        await fetch(`${base}/api/v1/health/`, { headers: { host: 'evil.example:80' } });
        await fetch(`${base}/api/v1/events/?since=x`, { headers: { 'x-auth-token': token } });
    });
    assert.deepEqual(lines.map((line) => line.split(' ').slice(1, 4).join(' ')), ['GET /api/v1/health/ 403', 'GET /api/v1/events/ 400']);
});
