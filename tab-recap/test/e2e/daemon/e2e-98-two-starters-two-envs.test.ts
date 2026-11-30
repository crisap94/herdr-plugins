import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FakeHcCore } from '@stateforge-labs/herdr-sdk/core/test-kit';
import { scratch } from '@stateforge-labs/workplaces-git/testkit';
import { en } from '#src/i18n/en.ts';
import type { RecapHostName } from '#src/ports/recap-host.ts';
import { ensureDaemon } from '../../../bin/ensure-daemon.ts';
import { daemonWorld, type DaemonWorld } from '../support/daemon-world.ts';

const PLUGIN = join(import.meta.dirname, '..', '..', '..');
const LAUNCHER = join(PLUGIN, 'src', 'daemon', 'launch.mjs');
const DESKTOP_ENTRY = join(PLUGIN, 'bin', 'tab-recap-desktop.ts');
const WITHIN = 20_000;
const fixture = scratch('e2e-98-');
const worlds: DaemonWorld[] = [];
const cores: FakeHcCore[] = [];

after(async () => {
    for (const world of worlds) {
        await world.close();
    }
    for (const core of cores) {
        await core.stop();
    }
    fixture.clean();
});

const nap = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });
const readJson = (path: string): Record<string, Record<string, unknown>> => {
    try {
        return JSON.parse(readFileSync(path, 'utf8'));
    } catch {
        return {};
    }
};

async function until(probe: () => boolean, what: string, describe: () => string): Promise<void> {
    const deadline = Date.now() + WITHIN;
    while (!probe()) {
        if (Date.now() > deadline) {
            throw new Error(`${what}: ${describe()}`);
        }
        await nap(50);
    }
}

function rootOf(name: string): string {
    const root = join(fixture.root, name);
    mkdirSync(root, { recursive: true });
    return root;
}

function inProcess(root: string, host: RecapHostName, env: Readonly<Record<string, string>>): Promise<unknown> {
    return ensureDaemon({
        root, launcher: LAUNCHER, mode: 'replace', host, env: { TAB_RECAP_SCOPE: 'off', ...env }, markerRoots: [], wedged: 'quiet', makeRoot: false, markers: 'check', messages: en.cli,
        deps: { spawn: () => ({ pid: undefined, unref: () => undefined }), log: () => undefined },
    });
}

const desktopRun = (env: Readonly<Record<string, string>>, command: string): Promise<number | null> => new Promise((resolve) => {
    const child = spawn(process.execPath, [DESKTOP_ENTRY, command], { cwd: PLUGIN, env, stdio: ['ignore', 'ignore', 'ignore'] });
    child.on('close', resolve);
});

test('two starters with different envs are both followed', { timeout: 60_000 }, async () => {
    const core = await FakeHcCore.start();
    cores.push(core);
    const world = await daemonWorld({ run: 'process' });
    worlds.push(world);
    const root = world.stateDir;
    const h1 = world.env['HERDR_SOCKET_PATH'] ?? '';
    const started = await world.command('start');
    assert.equal(started.code, 0, started.stderr);
    await world.awaitLog(/daemon \d+ up, state in /);
    const first = world.pidfile().pid ?? 0;
    await until(() => readJson(join(root, 'hosts.live.json'))['terminal']?.['state'] === 'connected', 'the first daemon wrote hosts.live.json', () => world.log());
    const ran = await desktopRun({ ...world.env, TAB_RECAP_STATE: join(root, 'desktop'), HERDR_SOCKET_PATH: '', HERDR_SOCKET: '', HC_SOCKET: core.path }, 'ensure');
    assert.equal(ran, 0);
    await world.awaitGone(first);
    await until(() => {
        const live = readJson(join(root, 'hosts.live.json'));
        return live['terminal']?.['state'] === 'connected' && live['desktop']?.['state'] === 'connected';
    }, 'both hosts connected', () => `${readFileSync(join(root, 'hosts.live.json'), 'utf8')}\n${world.log()}`);
    const hosts = readJson(join(root, 'hosts.json'));
    assert.deepEqual(hosts, { terminal: { socket: h1 }, desktop: { socket: core.path } });
    const second = world.pidfile().pid ?? 0;
    assert.notEqual(second, first);
    assert.equal([...world.log().matchAll(/daemon (\d+) up, state in /g)].length, 2, world.log());
    assert.equal(readJson(join(root, 'hosts.live.json'))['desktop']?.['socket'], core.path);
    assert.equal(readJson(join(root, 'hosts.live.json'))['terminal']?.['socket'], h1);
    assert.ok(core.seen.length > 0);
    const subscribedAfter = world.herdr.requests().length;
    assert.ok(subscribedAfter > 0);
    const environ = readFileSync(`/proc/${second}/environ`, 'utf8').split('\0');
    assert.ok(environ.includes('HERDR_SOCKET_PATH='), 'the new daemon reached h1 only through hosts.json');
});

test('a desktop stop and start keeps the hc socket hosts.json names, not the daemon env one', { timeout: 60_000 }, async () => {
    const core = await FakeHcCore.start();
    cores.push(core);
    const world = await daemonWorld({ run: 'process' });
    worlds.push(world);
    const root = world.stateDir;
    const liveDesktop = (): unknown => readJson(join(root, 'hosts.live.json'))['desktop']?.['state'];
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'hosts.json'), `${JSON.stringify({ desktop: { socket: core.path } })}\n`);
    assert.notEqual(world.env['HC_SOCKET'], core.path);
    const started = await world.command('start');
    assert.equal(started.code, 0, started.stderr);
    await until(() => liveDesktop() === 'connected', 'the desktop host follows hosts.json', () => world.log());
    const daemon = world.pidfile().pid ?? 0;
    const mod = { ...world.env, TAB_RECAP_STATE: join(root, 'desktop'), HERDR_SOCKET_PATH: '', HERDR_SOCKET: '', HC_SOCKET: core.path };
    assert.equal(await desktopRun(mod, 'stop'), 0);
    await until(() => liveDesktop() === 'off', 'the desktop host is off', () => world.log());
    assert.equal(await desktopRun(mod, 'start'), 0);
    await until(() => liveDesktop() === 'connected', 'the restarted desktop host is on the hosts.json socket', () => `${readFileSync(join(root, 'hosts.live.json'), 'utf8')}\n${world.log()}`);
    assert.equal(world.pidfile().pid, daemon);
    assert.equal(readJson(join(root, 'hosts.live.json'))['desktop']?.['socket'], core.path);
});

test('a hosts.live.json left by an earlier daemon does not make the starter take over the one booting now', { timeout: 60_000 }, async () => {
    const world = await daemonWorld({ run: 'process' });
    worlds.push(world);
    const root = world.stateDir;
    const started = await world.command('start');
    assert.equal(started.code, 0, started.stderr);
    await until(() => readJson(join(root, 'hosts.live.json'))['terminal']?.['state'] === 'connected', 'the daemon wrote hosts.live.json', () => world.log());
    const daemon = world.pidfile().pid ?? 0;
    assert.equal(readJson(join(root, 'hosts.live.json'))['pid'], daemon);
    const earlier = daemon + 1;
    writeFileSync(join(root, 'hosts.live.json'), `${JSON.stringify({ pid: earlier, terminal: { socket: join(root, 'earlier.sock'), state: 'connected', at: 1 } })}\n`);
    const again = await world.command('start');
    assert.equal(again.code, 0, again.stderr);
    assert.match(again.stdout, /already running/);
    assert.equal(world.pidfile().pid, daemon);
    assert.ok(world.alive(daemon));
    assert.equal([...world.log().matchAll(/daemon (\d+) up, state in /g)].length, 1, world.log());
});

test("the desktop starter writes the socket from its env, not the runner's", { timeout: 30_000 }, async () => {
    const root = rootOf('desk-env');
    const tmp = rootOf('desk-env-tmp');
    const saved = process.env['HC_SOCKET'];
    process.env['HC_SOCKET'] = join(tmp, 'runner.sock');
    try {
        await inProcess(root, 'desktop', { HC_SOCKET: join(tmp, 'hc.sock') });
        assert.equal(readJson(join(root, 'hosts.json'))['desktop']?.['socket'], join(tmp, 'hc.sock'));
        await inProcess(root, 'desktop', { XDG_RUNTIME_DIR: join(tmp, 'run'), HC_SESSION: 't' });
        assert.equal(readJson(join(root, 'hosts.json'))['desktop']?.['socket'], join(tmp, 'run', 'herdr-core', 't.sock'));
        assert.doesNotMatch(readFileSync(join(root, 'hosts.json'), 'utf8'), /runner\.sock/);
    } finally {
        if (saved === undefined) {
            delete process.env['HC_SOCKET'];
        } else {
            process.env['HC_SOCKET'] = saved;
        }
    }
});

test("a starter never writes the other host's socket", { timeout: 30_000 }, async () => {
    const root = rootOf('other-key');
    const tmp = rootOf('other-key-tmp');
    await inProcess(root, 'terminal', { HERDR_SOCKET_PATH: join(tmp, 'h1.sock'), HC_SOCKET: join(tmp, 'a.sock') });
    await inProcess(root, 'terminal', { HERDR_SOCKET_PATH: join(tmp, 'h1.sock'), HC_SOCKET: join(tmp, 'b.sock') });
    assert.deepEqual(readJson(join(root, 'hosts.json')), { terminal: { socket: join(tmp, 'h1.sock') } });
    await inProcess(root, 'desktop', { HERDR_SOCKET_PATH: join(tmp, 'h2.sock'), HC_SOCKET: join(tmp, 'c.sock') });
    assert.deepEqual(readJson(join(root, 'hosts.json')), { terminal: { socket: join(tmp, 'h1.sock') }, desktop: { socket: join(tmp, 'c.sock') } });
});

test('a terminal starter with no herdr socket in its env writes no terminal key', { timeout: 30_000 }, async () => {
    const root = rootOf('no-herdr');
    const tmp = rootOf('no-herdr-tmp');
    writeFileSync(join(root, 'hosts.json'), `${JSON.stringify({ terminal: { socket: join(tmp, 'h1.sock') } })}\n`);
    await inProcess(root, 'terminal', { HERDR_SOCKET_PATH: '', HERDR_SOCKET: '', HOME: tmp });
    assert.equal(readJson(join(root, 'hosts.json'))['terminal']?.['socket'], join(tmp, 'h1.sock'));
    await inProcess(root, 'terminal', { HOME: tmp });
    assert.equal(readJson(join(root, 'hosts.json'))['terminal']?.['socket'], join(tmp, 'h1.sock'));
    assert.equal(existsSync(join(root, 'hosts.json.lock')), false);
});
