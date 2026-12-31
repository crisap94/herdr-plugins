import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_SOCKET_DIR, API_SOCKET_FILE, errorJson } from '#src/wire/api/index.ts';
import type { ApiClient, Feature } from '#src/wire/api/index.ts';
import { connect, endpointsOf, locationsOf, systemConnectIo } from '../bin/api/connect.ts';
import { NOT_RUNNING, olderLine, pluginVersionOf, RESTARTING, withFallback } from '../bin/api/fallback.ts';
import type { ApiPath, FallbackIo, PathResult } from '../bin/api/fallback.ts';

const TOKEN = 'secret-token';

interface Said {
    readonly status: number;
    readonly body: unknown;
}

type Reply = (path: string) => Said;

const json = (status: number, body: unknown): Said => ({ status, body });
const health = (over: Record<string, unknown> = {}): Said => json(200, { isOk: true, version: 1, plugin: '3.21.0', pid: 1, startedAt: 1, seq: 0, features: ['tabs', 'hosts'], ...over });
const answering = (over: Record<string, unknown> = {}): Reply => (path) => (path === '/api/v1/health/' ? health(over) : json(200, { results: [] }));

interface Daemon {
    readonly io: FallbackIo;
    readonly legacy: number[];
    readonly errors: string[];
    readonly state: string;
}

function folder(): { readonly root: string; readonly state: string; readonly gui: string } {
    const root = mkdtempSync(join(tmpdir(), 'tab-recap-thin-'));
    return { root, state: root, gui: join(root, 'desktop') };
}

function ioOver(root: string, plugin: string): { readonly io: FallbackIo; readonly errors: string[] } {
    const errors: string[] = [];
    const locations = locationsOf({ TAB_RECAP_STATE: root }, root);
    return { errors, io: { connect: () => connect(systemConnectIo(locations)), plugin: () => plugin, err: (line) => { errors.push(line); } } };
}

async function withDaemon(reply: Reply, how: 'socket' | 'tcp', run: (daemon: Daemon) => Promise<void>, plugin = '3.21.0'): Promise<void> {
    const where = folder();
    const server: Server = createServer((request, response) => {
        const said = how === 'tcp' && request.headers['x-auth-token'] !== TOKEN ? json(401, errorJson('unauthorized', 'no token')) : reply(request.url ?? '');
        response.writeHead(said.status, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify(said.body));
    });
    if (how === 'socket') {
        mkdirSync(join(where.state, API_SOCKET_DIR), { recursive: true });
        await listening(server, join(where.state, API_SOCKET_DIR, API_SOCKET_FILE));
    } else {
        const port = await listening(server, { port: 0, host: '127.0.0.1' });
        mkdirSync(where.gui, { recursive: true });
        writeFileSync(join(where.gui, 'api.json'), JSON.stringify({ version: 1, port, token: TOKEN, pid: 1, startedAt: 1 }));
    }
    const { io, errors } = ioOver(where.root, plugin);
    try {
        await run({ io, legacy: [], errors, state: where.state });
    } finally {
        server.closeAllConnections();
        server.close();
        rmSync(where.root, { recursive: true, force: true });
    }
}

const oldHealth: Reply = (path) => (path === '/api/v1/health/' ? json(200, { ok: true }) : json(404, errorJson('not-found', 'x')));
const noRoute: Reply = (path) => (path === '/api/v1/health/' ? health() : json(404, errorJson('not-found', 'no such route')));
const blocked: Reply = (path) => (path === '/api/v1/health/' ? health() : json(409, errorJson('blocked', 'blocked')));

function listening(server: Server, where: string | { readonly port: number; readonly host: string }): Promise<number> {
    return new Promise((resolve) => {
        const done = (): void => {
            const address = server.address();
            resolve(typeof address === 'object' && address !== null ? address.port : 0);
        };
        if (typeof where === 'string') {
            server.listen(where, done);
        } else {
            server.listen(where.port, where.host, done);
        }
    });
}

const listTabs: ApiPath = async (client: ApiClient): Promise<PathResult> => {
    const answer = await client.call<{ readonly results: readonly unknown[] }>('tabs.list', {});
    if (answer.kind === 'down') {
        return { kind: 'down', why: answer.why };
    }
    return answer.kind === 'ok' ? { kind: 'done', code: 0 } : { kind: 'refused', probe: { status: answer.status, error: answer.body.error } };
};

const run = (daemon: Daemon, feature: Feature, path: ApiPath, whenDown: 'say' | 'local' = 'say'): Promise<number> => withFallback(daemon.io, feature, path, () => { daemon.legacy.push(1); return Promise.resolve(5); }, { whenDown });

for (const how of ['socket', 'tcp'] as const) {
    test(`over ${how}: a current daemon that serves the group runs the api path, and the legacy path stays unused`, async () => {
        await withDaemon(answering(), how, async (daemon) => {
            assert.equal(await run(daemon, 'tabs', listTabs), 0);
            assert.deepEqual(daemon.legacy, []);
            assert.deepEqual(daemon.errors, []);
        });
    });

    test(`over ${how}: an old health answer ({ok: true}, no features) says the daemon must restart, and no previous path runs`, async () => {
        await withDaemon(oldHealth, how, async (daemon) => {
            assert.equal(await run(daemon, 'tabs', () => Promise.reject(new Error('the api path must not run'))), 1);
            assert.deepEqual(daemon.legacy, []);
            assert.deepEqual(daemon.errors, [olderLine(null, '3.21.0')]);
        });
    });

    test(`over ${how}: a features list without the group says the daemon must restart, and no previous path runs`, async () => {
        await withDaemon(answering({ features: ['hosts'] }), how, async (daemon) => {
            assert.equal(await run(daemon, 'tabs', () => Promise.reject(new Error('the api path must not run'))), 1);
            assert.deepEqual(daemon.legacy, []);
            assert.deepEqual(daemon.errors, ['tab-recap: 1 — the daemon does not serve this command: restart the daemon']);
        });
    });

    test(`over ${how}: a route that answers 404 not-found says the daemon must restart, and no previous path runs`, async () => {
        await withDaemon(noRoute, how, async (daemon) => {
            assert.equal(await run(daemon, 'tabs', listTabs), 1);
            assert.deepEqual(daemon.legacy, []);
            assert.deepEqual(daemon.errors, [olderLine('3.21.0', '3.21.0')]);
        });
    });

    test(`over ${how}: a daemon plugin older than the client says daemon vX, restart, and no previous path runs`, async () => {
        await withDaemon(answering({ plugin: '3.20.3' }), how, async (daemon) => {
            assert.equal(await run(daemon, 'tabs', () => Promise.reject(new Error('the api path must not run'))), 1);
            assert.deepEqual(daemon.legacy, []);
            assert.deepEqual(daemon.errors, ['tab-recap: 1 — the daemon is v3.20.3, this client is v3.21.0: restart the daemon']);
        });
    });

    test(`over ${how}: a word that stays local runs its local path against an older daemon`, async () => {
        await withDaemon(answering({ plugin: '3.20.3' }), how, async (daemon) => {
            assert.equal(await withFallback(daemon.io, 'tabs', () => Promise.reject(new Error('the api path must not run')), () => { daemon.legacy.push(1); return Promise.resolve(5); }, { whenDown: 'local', whenOlder: 'local' }), 5);
            assert.deepEqual(daemon.legacy, [1]);
        });
    });

    test(`over ${how}: a daemon plugin newer than the client is called, since /api/v1/ only adds`, async () => {
        await withDaemon(answering({ plugin: '3.22.0' }), how, async (daemon) => {
            assert.equal(await run(daemon, 'tabs', listTabs), 0);
            assert.deepEqual(daemon.legacy, []);
        });
    });

    test(`over ${how}: any other refusal is said once with exit 1, and the legacy path stays unused`, async () => {
        await withDaemon(blocked, how, async (daemon) => {
            assert.equal(await run(daemon, 'tabs', listTabs), 1);
            assert.deepEqual(daemon.legacy, []);
            assert.deepEqual(daemon.errors, ['tab-recap: 1 — blocked']);
        });
    });
}

test('with no daemon an api word prints not running and exits 1; a word that is local when down runs its legacy path', async () => {
    const where = folder();
    try {
        const { io, errors } = ioOver(where.root, '3.21.0');
        const daemon: Daemon = { io, legacy: [], errors, state: where.state };
        assert.equal(await run(daemon, 'tabs', () => Promise.reject(new Error('the api path must not run'))), 1);
        assert.deepEqual(errors, [NOT_RUNNING]);
        assert.deepEqual(daemon.legacy, []);
        assert.equal(await run(daemon, 'hosts', () => Promise.reject(new Error('the api path must not run')), 'local'), 5);
        assert.deepEqual(daemon.legacy, [1]);
        assert.deepEqual(errors, [NOT_RUNNING]);
    } finally {
        rmSync(where.root, { recursive: true, force: true });
    }
});

test('a stale socket file with no listener is skipped, and the tcp endpoint of api.json answers', async () => {
    await withDaemon(answering(), 'tcp', async (daemon) => {
        mkdirSync(join(daemon.state, API_SOCKET_DIR), { recursive: true });
        writeFileSync(join(daemon.state, API_SOCKET_DIR, API_SOCKET_FILE), '');
        assert.equal(await run(daemon, 'tabs', listTabs), 0);
        assert.deepEqual(daemon.legacy, []);
    });
});

test('the daemon drops the call after it was found: restarting is said, and the legacy path stays unused', async () => {
    await withDaemon(answering(), 'socket', async (daemon) => {
        assert.equal(await run(daemon, 'tabs', () => Promise.resolve({ kind: 'down', why: 'dropped' })), 1);
        assert.equal(await run(daemon, 'tabs', () => Promise.resolve({ kind: 'down', why: 'starting' })), 1);
        assert.deepEqual(daemon.errors, [RESTARTING, RESTARTING]);
        assert.deepEqual(daemon.legacy, []);
    });
});

test('locations follow TAB_RECAP_STATE, then HERDR_PLUGIN_STATE_DIR, then the default folder; api.json lives in the gui folder', () => {
    assert.deepEqual(locationsOf({ TAB_RECAP_STATE: '/a', HERDR_PLUGIN_STATE_DIR: '/b' }, '/h'), { stateDir: '/a', guiDir: '/a/desktop' });
    assert.deepEqual(locationsOf({ HERDR_PLUGIN_STATE_DIR: '/b' }, '/h'), { stateDir: '/b', guiDir: '/b/desktop' });
    assert.deepEqual(locationsOf({ TAB_RECAP_STATE: '', TAB_RECAP_GUI_DIR: '/g' }, '/h'), { stateDir: '/h/.local/state/herdr/plugins/tab-recap', guiDir: '/g' });
});

test('api.sock is tried first, api.json second; a broken api.json gives no tcp endpoint and a named socket wins over the default', () => {
    const files = new Map<string, string>([['/g/api.json', JSON.stringify({ port: 4000, token: 't', socket: '/named.sock' })]]);
    const io = { locations: { stateDir: '/s', guiDir: '/g' }, exists: (path: string): boolean => path === '/named.sock' || path === '/s/api/api.sock', read: (path: string): string | null => files.get(path) ?? null };
    assert.deepEqual(endpointsOf(io), [{ kind: 'socket', path: '/named.sock' }, { kind: 'tcp', port: 4000, token: 't' }]);
    files.set('/g/api.json', JSON.stringify({ port: 'x', token: 't' }));
    assert.deepEqual(endpointsOf(io), [{ kind: 'socket', path: '/s/api/api.sock' }]);
    files.set('/g/api.json', '{not json');
    assert.deepEqual(endpointsOf(io), [{ kind: 'socket', path: '/s/api/api.sock' }]);
    files.delete('/g/api.json');
    assert.deepEqual(endpointsOf({ ...io, exists: () => false }), []);
});

test('the client version is read from herdr-plugin.toml, and an unreadable manifest counts as the oldest client', () => {
    assert.equal(pluginVersionOf('/p', () => 'name = "tab-recap"\nversion = "3.21.0"\n'), '3.21.0');
    assert.equal(pluginVersionOf('/p', () => null), '0.0.0');
    assert.equal(pluginVersionOf('/p', () => 'version = "next"'), '0.0.0');
});
