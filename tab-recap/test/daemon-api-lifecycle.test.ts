import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConnection } from 'node:net';
import { FakeHcCore } from '@stateforge-labs/herdr-sdk/core/test-kit';
import { instant, must, parseDirectory, type Instant } from '@stateforge-labs/session-ledger';
import { openStoreAt, type Store } from '#src/adapters/db/database.ts';
import { DaemonBus } from '#src/adapters/api/bus.ts';
import { startDesktopApi } from '#src/adapters/api/start.ts';
import type { DesktopApi } from '#src/adapters/api/server.ts';
import { apiContextOf, apiLinkOf } from '#src/adapters/desktop/frontend.ts';
import { SystemClock } from '#src/adapters/os/system-clock.ts';
import { stageHosts, type Hosts } from '#src/daemon/hosts.ts';
import { Informer, type InformerHooks } from '#src/recap/application/informer.ts';
import type { FsPath } from '#src/recap/domain/fs-path.ts';
import { DEFAULT_POLICY } from '#src/recap/domain/policy.ts';
import { daemonWorld } from './e2e/support/daemon-world.ts';

interface Found { readonly port: number; readonly token: string }

interface Answer { readonly status: number; readonly text: string }

const systemNow = (): Instant => instant(Date.now());

const nap = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

const discoveryAt = (dir: string): Found => JSON.parse(readFileSync(join(dir, 'api.json'), 'utf8')) as Found;

function ask(found: Found, path: string, over: { readonly host?: string; readonly token?: string; readonly method?: string } = {}): Promise<Answer> {
    return new Promise((resolve, reject) => {
        const sent = request({ host: '127.0.0.1', port: found.port, method: over.method ?? 'GET', path, agent: false, headers: { host: over.host ?? `127.0.0.1:${found.port}`, authorization: `Bearer ${over.token ?? found.token}` } }, (response) => {
            const chunks: Buffer[] = [];
            response.on('data', (chunk: Buffer) => chunks.push(chunk));
            response.on('end', () => { resolve({ status: response.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }); });
        });
        sent.on('error', reject);
        sent.end();
    });
}

const epochOf = async (found: Found): Promise<number> => (JSON.parse((await ask(found, '/v1/events?since=0&wait=0')).text) as { epoch: number }).epoch;

function reachable(port: number): Promise<boolean> {
    return new Promise((resolve) => {
        const socket = createConnection(port, '127.0.0.1');
        socket.on('connect', () => { socket.destroy(); resolve(true); });
        socket.on('error', () => { resolve(false); });
    });
}

async function until(ready: () => boolean | Promise<boolean>, what: string): Promise<void> {
    const deadline = Date.now() + 15_000;
    while (!(await ready()) && Date.now() < deadline) { await nap(25); }
    assert.ok(await ready(), what);
}

const ENGINE_ROUTE = '/v1/tabs/t1/compact-message';

describe('the daemon serves the API with the desktop host off', () => {
    test('health, index and the shut engine routes answer, a wrong Host is refused first, and stopping removes the file and the listener', { timeout: 60_000 }, async () => {
        const scratch = mkdtempSync(join(tmpdir(), 'daemon-api-'));
        const gui = join(scratch, 'gui-moved');
        const world = await daemonWorld({ env: { TAB_RECAP_HOSTS: 'terminal', TAB_RECAP_GUI_DIR: gui, TAB_RECAP_API: '' }, paced: true });
        try {
            world.daemon();
            await world.awaitLog(/daemon \d+ up, state in \S+/);
            const dir = join(gui, 'gui');
            await until(() => existsSync(join(dir, 'api.json')), 'api.json is written at the daemon start');
            const found = discoveryAt(dir);
            assert.equal((await ask(found, '/v1/health')).status, 200);
            const index = await ask(found, '/v1/index');
            assert.equal(index.status, 200);
            assert.deepEqual(JSON.parse(index.text), { version: 1, tabs: [] });
            writeFileSync(join(dir, 'index.json'), '{"version":1,"tabs":[{"tab":"t1"}]}');
            assert.equal((await ask(found, ENGINE_ROUTE)).status, 503);
            const refused = await ask(found, '/v1/index', { host: 'evil.example:80', token: 'wrong' });
            assert.equal(refused.status, 403);
            assert.deepEqual(JSON.parse(refused.text), { error: 'bad-host' });
            assert.equal((await ask(found, '/v1/index', { token: 'wrong' })).status, 401);
            await world.stop();
            await until(() => !existsSync(join(dir, 'api.json')), 'api.json is removed at the stop');
            await until(async () => !(await reachable(found.port)), 'the listener is closed at the stop');
        } finally {
            await world.close();
        }
    });
});

describe('a root daemon whose desktop merge is blocked', () => {
    test('starts no API and leaves the api.json of the desktop-dir daemon alone', { timeout: 60_000 }, async () => {
        const world = await daemonWorld({ env: { TAB_RECAP_HOSTS: 'terminal' }, paced: true });
        try {
            const dir = join(world.stateDir, 'desktop', 'gui');
            const foreign = JSON.stringify({ version: 1, port: 1, token: 'desktop-dir-daemon', pid: 1, startedAt: 1 });
            mkdirSync(dir, { recursive: true });
            writeFileSync(join(dir, 'api.json'), foreign);
            writeFileSync(join(world.stateDir, 'merge-blocked'), 'fact\nwhy\n\n2026-01-01T00:00:00.000Z\n');
            const child = world.daemon();
            await world.awaitLog(/daemon \d+ up, state in \S+/);
            await nap(300);
            assert.equal(readFileSync(join(dir, 'api.json'), 'utf8'), foreign);
            assert.equal(world.alive(child.pid), true);
            await world.stop();
            assert.equal(readFileSync(join(dir, 'api.json'), 'utf8'), foreign);
        } finally {
            await world.close();
        }
    });
});

const QUIET: InformerHooks = { onIntents: () => Promise.resolve(), onBlind: () => undefined, onUnknownKind: () => undefined, onBeat: () => undefined, sessionIdentity: () => null };

describe('a desktop host that disconnects and connects again', () => {
    let root = '';
    let dir = '';
    let core: FakeHcCore;
    let store: Store;
    let hosts: Hosts;
    let api: DesktopApi | null = null;
    let bus: DaemonBus;

    before(async () => {
        root = mkdtempSync(join(tmpdir(), 'daemon-api-hosts-'));
        dir = join(root, 'gui');
        mkdirSync(join(root, 'state'), { recursive: true });
        core = await FakeHcCore.start();
        core.terminals = [];
        const opened = openStoreAt(join(root, 'state', 'tab-recap.db') as FsPath);
        assert.equal(opened.kind, 'ready');
        store = opened;
        bus = new DaemonBus(systemNow);
        const link = apiLinkOf(bus, systemNow);
        const staged = stageHosts(store, { names: ['desktop'], storeHost: 'desktop' });
        hosts = staged.hosts({
            root: must(parseDirectory(root)),
            time: { clock: new SystemClock() },
            informerFor: (fleet) => new Informer(fleet, new SystemClock(), DEFAULT_POLICY, QUIET),
            log: () => undefined,
            flush: () => Promise.resolve(),
            desktop: { path: core.path, claudeHome: must(parseDirectory(join(root, 'home', '.claude'))) },
            api: link,
        });
        process.env['TAB_RECAP_GUI_DIR'] = root;
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'index.json'), '{"version":1,"tabs":[{"tab":"t1"}]}');
        api = startDesktopApi(apiContextOf(link, store.requests, systemNow), () => undefined);
        await until(() => existsSync(join(dir, 'api.json')), 'api.json is written before any host starts');
    });

    after(async () => {
        api?.close();
        await hosts.stop();
        store.close();
        await core.stop();
        delete process.env['TAB_RECAP_GUI_DIR'];
    });

    test('keeps the port, the token and the epoch, and answers 503 for the engine routes only while it is off', { timeout: 60_000 }, async () => {
        const found = discoveryAt(dir);
        const epoch = await epochOf(found);
        assert.equal((await ask(found, ENGINE_ROUTE)).status, 503);
        await hosts.start('desktop');
        await until(async () => (await ask(found, ENGINE_ROUTE)).status === 400, 'the engine is bound once the desktop host is on');
        await hosts.stop('desktop');
        await until(async () => (await ask(found, ENGINE_ROUTE)).status === 503, 'the engine slot is cleared when the desktop host is off');
        assert.equal((await ask(found, '/v1/health')).status, 200);
        await hosts.start('desktop');
        await until(async () => (await ask(found, ENGINE_ROUTE)).status === 400, 'the engine is bound again after the reconnect');
        assert.deepEqual(discoveryAt(dir), found);
        assert.equal(await epochOf(found), epoch);
        assert.equal(bus.waiting(), 0);
    });
});
