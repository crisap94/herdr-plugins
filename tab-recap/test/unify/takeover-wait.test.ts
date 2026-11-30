import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { en } from '#src/i18n/en.ts';
import { EVENT_STOP_MS, FLUSH_STOP_MS } from '#src/daemon/timing.ts';
import { SHUTDOWN_MS } from '#src/daemon/shutdown.ts';
import { ensureDaemon, TAKEOVER_WAIT_MS, type EnsureDeps, type EnsureOptions } from '../../bin/ensure-daemon.ts';

const OLD = 4242;
const NEW = 5151;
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
        log: (line, to) => { if (to === 'stderr') { err.push(line); } },
    };
    return { root, clock, kills, spawns, err, deps, env };
}

const options = (w: World, markerRoots: readonly string[] = []): EnsureOptions => ({
    root: w.root, launcher: '/x/tab-recap/src/daemon/launch.mjs', mode: 'replace', env: w.env, markerRoots, wedged: 'announce', makeRoot: false, markers: 'check', messages: en.cli, deps: w.deps,
});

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
