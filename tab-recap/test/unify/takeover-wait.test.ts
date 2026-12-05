import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { must } from '@stateforge-labs/session-ledger';
import { codeVersion } from '#src/adapters/os/plugin-version.ts';
import { en } from '#src/i18n/en.ts';
import { parsePid } from '#src/recap/domain/pid.ts';
import { EVENT_STOP_MS, FLUSH_STOP_MS } from '#src/daemon/timing.ts';
import { SHUTDOWN_MS } from '#src/daemon/shutdown.ts';
import { ensureDaemon, TAKEOVER_WAIT_MS, type EnsureDeps, type EnsureOptions } from '../../bin/ensure-daemon.ts';
import { lineOf } from '#test/support/launch-line.ts';

const OLD = 4242;
const NEW = 5151;
const STARTER = 6161;
const DAEMON_CMD = '/usr/bin/bun /x/tab-recap/src/daemon/launch.mjs';
const temp = mkdtempSync(join(tmpdir(), 'takeover-wait-'));

after(() => {
    rmSync(temp, { recursive: true, force: true });
});

interface World {
    readonly root: string;
    readonly clock: { now: number };
    readonly kills: string[];
    readonly spawns: string[];
    readonly err: string[];
    readonly out: string[];
    readonly deps: Partial<EnsureDeps>;
    readonly env: Readonly<Record<string, string>>;
}

function world(name: string, exitsAt: number, oldRoot?: string): World {
    const root = join(temp, name, 'root');
    mkdirSync(root, { recursive: true });
    const holderRoot = oldRoot ?? root;
    mkdirSync(holderRoot, { recursive: true });
    writeFileSync(join(holderRoot, 'daemon.pid'), `${OLD}\n`);
    const clock = { now: 0 };
    const kills: string[] = [];
    const spawns: string[] = [];
    const err: string[] = [];
    const out: string[] = [];
    const home = join(temp, name, 'home');
    const env = {
        HOME: home, XDG_RUNTIME_DIR: join(home, 'run'), HERDR_PLUGIN_CONFIG_DIR: join(home, 'config'), HERDR_PLUGIN_STATE_DIR: root, TAB_RECAP_STATE: root,
        HERDR_SOCKET_PATH: join(home, 'no-herdr.sock'), HC_SOCKET: join(home, 'hc-absent.sock'),
    };
    const deps: Partial<EnsureDeps> = {
        alive: (pid) => pid === OLD && clock.now < exitsAt,
        cmdline: (pid) => (pid === OLD ? '/usr/bin/bun /x/tab-recap/src/daemon/launch.mjs' : ''),
        sleep: (ms) => { clock.now += ms; return Promise.resolve(); },
        now: () => clock.now,
        kill: (pid, signal) => { kills.push(`${pid} ${signal}`); },
        spawn: (_command, args) => { spawns.push(args.join(' ')); return { pid: NEW, unref: () => {} }; },
        log: (line, to) => { if (to === 'stderr') { err.push(line); } else { out.push(line); } },
    };
    return { root, clock, kills, spawns, err, out, deps, env };
}

const options = (w: World, markerRoots: readonly string[] = []): EnsureOptions => ({
    root: w.root, line: lineOf(process.execPath, ['/x/tab-recap/src/daemon/launch.mjs']), mode: 'replace', env: w.env, markerRoots, wedged: 'announce', makeRoot: false, markers: 'check', messages: en.cli, deps: w.deps,
});

const running = (pid: number): string => `tab-recap: ${en.cli.daemonRunning(must(parsePid(pid)))}`;

function lockedWorld(name: string, version: string): World {
    const w = world(name, 1_000);
    rmSync(join(w.root, 'daemon.pid'));
    writeFileSync(join(w.root, 'daemon.lock'), `${OLD}\n${version}\n${Date.now()}\n\n`);
    return w;
}

function startingWorld(name: string, starting: string, liveDaemon?: number): World {
    const w = world(name, 0);
    w.clock.now = Date.now();
    writeFileSync(join(w.root, 'daemon.starting'), starting);
    let slept = 0;
    const deps: Partial<EnsureDeps> = {
        ...w.deps,
        alive: (pid) => pid === STARTER || pid === liveDaemon,
        cmdline: (pid) => (pid === liveDaemon ? DAEMON_CMD : ''),
        sleep: (ms) => {
            w.clock.now += ms;
            slept += 1;
            if (liveDaemon !== undefined && slept === 3) {
                writeFileSync(join(w.root, 'daemon.lock'), `${liveDaemon}\n\n${Date.now()}\n\n`);
            }
            return Promise.resolve();
        },
    };
    return { ...w, deps };
}

const keep = (w: World): EnsureOptions => ({ ...options(w), mode: 'keep' });

test('an old daemon that takes 30 s to stop is waited for', async () => {
    const w = world('thirty', 30_000);
    assert.equal(await ensureDaemon(options(w)), 'started');
    assert.ok(w.clock.now >= 30_000);
    assert.equal(w.spawns.length, 1);
    assert.deepEqual(w.kills, [`${OLD} SIGTERM`]);
    assert.equal(existsSync(join(w.root, 'daemon.stopping')), false);
});

test('one that takes 50 s: the first ensure says stopping, the next continues', async () => {
    const w = world('fifty', 50_000);
    assert.equal(await ensureDaemon(options(w)), 'stopping');
    assert.ok(w.clock.now >= 45_000);
    assert.deepEqual(w.err, [`tab-recap: 1 — ${en.cli.daemonStillStopping}`]);
    assert.equal(readFileSync(join(w.root, 'daemon.stopping'), 'utf8').trim(), String(OLD));
    assert.equal(w.spawns.length, 0);
    assert.equal(await ensureDaemon(options(w)), 'started');
    assert.ok(w.clock.now >= 50_000);
    assert.equal(w.spawns.length, 1);
    assert.deepEqual(w.kills, [`${OLD} SIGTERM`]);
    assert.equal(existsSync(join(w.root, 'daemon.stopping')), false);
});

test('a marker at another target root is honoured by the next ensure', async () => {
    const other = join(temp, 'other-root', 'other');
    const w = world('other-root', 50_000, other);
    assert.equal(await ensureDaemon(options(w, [other])), 'stopping');
    assert.equal(readFileSync(join(other, 'daemon.stopping'), 'utf8').trim(), String(OLD));
    assert.equal(existsSync(join(w.root, 'daemon.stopping')), false);
    assert.equal(await ensureDaemon(options(w, [other])), 'started');
    assert.equal(existsSync(join(other, 'daemon.stopping')), false);
    assert.equal(w.spawns.length, 1);
    assert.deepEqual(w.kills, [`${OLD} SIGTERM`]);
});

test('the takeover wait covers the old daemon\'s whole stop budget', () => {
    assert.ok(TAKEOVER_WAIT_MS > 2 * EVENT_STOP_MS + SHUTDOWN_MS + FLUSH_STOP_MS);
    const wait: number = TAKEOVER_WAIT_MS;
    assert.ok(wait >= 45_000);
});

test('replace keeps a daemon of the current version', async () => {
    const current = codeVersion();
    assert.notEqual(current, null);
    const w = lockedWorld('current', current ?? '');
    assert.equal(await ensureDaemon(options(w)), 'running');
    assert.deepEqual(w.kills, []);
    assert.equal(w.spawns.length, 0);
    assert.deepEqual(w.out, [running(OLD)]);
});

test('replace takes over a daemon of an older version', async () => {
    const w = lockedWorld('older', '0.0.1');
    assert.equal(await ensureDaemon(options(w)), 'started');
    assert.deepEqual(w.kills, [`${OLD} SIGTERM`]);
    assert.equal(w.spawns.length, 1);
});

test('replace takes over a current daemon when the hosts changed', async () => {
    const w = lockedWorld('hosts-changed', codeVersion() ?? '');
    assert.equal(await ensureDaemon({ ...options(w), reason: 'hosts-changed' }), 'started');
    assert.deepEqual(w.kills, [`${OLD} SIGTERM`]);
    assert.equal(w.spawns.length, 1);
});

test('keep never takes over an older daemon', async () => {
    const w = lockedWorld('keep-older', '0.0.1');
    assert.equal(await ensureDaemon(keep(w)), 'running');
    assert.deepEqual(w.kills, []);
    assert.equal(w.spawns.length, 0);
});

test('a live starter that brings up no daemon within 10 s is taken over, and one daemon is spawned', async () => {
    const w = startingWorld('starting-live', `${STARTER}\n`);
    const began = w.clock.now;
    assert.equal(await ensureDaemon(keep(w)), 'started');
    assert.equal(w.spawns.length, 1);
    assert.ok(w.clock.now - began >= 10_000);
    assert.equal(w.out.filter((line) => line.startsWith(running(STARTER))).length, 0);
    assert.equal(existsSync(join(w.root, 'daemon.starting')), false);
});

test('the daemon that the other starter brings up is reported', async () => {
    const w = startingWorld('starting-contender', `${STARTER}\n`, NEW);
    const began = w.clock.now;
    assert.equal(await ensureDaemon(keep(w)), 'running');
    assert.equal(w.spawns.length, 0);
    assert.ok(w.clock.now - began < 10_000);
    assert.deepEqual(w.out, [running(NEW)]);
});

test('a daemon.starting left by a dead starter is replaced', async () => {
    const w = startingWorld('starting-dead', '7\n');
    assert.equal(await ensureDaemon(keep(w)), 'started');
    assert.equal(w.spawns.length, 1);
    assert.equal(existsSync(join(w.root, 'daemon.starting')), false);
});

test('a daemon.starting older than 10 s is replaced even when its pid is alive', async () => {
    const w = startingWorld('starting-old', `${STARTER}\n`);
    const old = new Date(Date.now() - 11_000);
    utimesSync(join(w.root, 'daemon.starting'), old, old);
    assert.equal(await ensureDaemon(keep(w)), 'started');
    assert.equal(w.spawns.length, 1);
    assert.equal(existsSync(join(w.root, 'daemon.starting')), false);
});

test('an unreadable daemon.starting is replaced', async () => {
    const w = startingWorld('starting-garbage', 'not a pid\n');
    assert.equal(await ensureDaemon(keep(w)), 'started');
    assert.equal(w.spawns.length, 1);
});
