import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FakeHcCore } from '@stateforge-labs/herdr-sdk/core/test-kit';
import { daemonWorld, type DaemonWorld, type Ran } from '../support/daemon-world.ts';

const WITHIN = 15_000;
const SETTLE_MS = 1500;

let core: FakeHcCore;
let world: DaemonWorld;
let state: string;
let started: number | null = null;

const nap = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

const alive = (pid: number): boolean => world.alive(pid);

function desktop(...args: readonly string[]): Promise<Ran> {
    return world.desktop(args, { TAB_RECAP_STATE: join(state, 'desktop') });
}

async function pidOfStatus(): Promise<number> {
    const deadline = Date.now() + WITHIN;
    while (Date.now() < deadline) {
        const match = /daemon\s+pid (\d+)/.exec((await desktop('status')).stdout);
        if (match !== null) { return Number(match[1]); }
        await nap(50);
    }
    throw new Error('the desktop daemon never showed in status');
}

before(async () => {
    core = await FakeHcCore.start();
    world = await daemonWorld({ env: { HC_SOCKET: core.path, HERDR_SOCKET_PATH: join(core.path, '..', 'no-herdr.sock'), HERDR_SOCKET: join(core.path, '..', 'no-herdr.sock') }, paced: true });
    state = world.stateDir;
});

after(async () => {
    await world.close();
    await core.stop();
});

test('status before any start says the daemon is not running and names the scratch state folder', { timeout: 30_000 }, async () => {
    const ran = await desktop('status');
    assert.equal(ran.code, 0, ran.stderr);
    assert.match(ran.stdout, /not running/);
    assert.ok(ran.stdout.includes(state), ran.stdout);
});

test('an unknown word, no word, a refresh and a doc with no tab are usage errors, exit 2', { timeout: 30_000 }, async () => {
    for (const args of [['nope'], [], ['refresh'], ['doc']]) {
        assert.equal((await desktop(...args)).code, 2, args.join(' '));
    }
});

test('start runs one desktop daemon that status names', { timeout: 30_000 }, async () => {
    const ran = await desktop('start');
    assert.equal(ran.code, 0, ran.stderr);
    const named = Number(/pid (\d+)/.exec(ran.stdout)?.[1]);
    assert.ok(Number.isInteger(named) && named > 0, ran.stdout);
    started = named;
    assert.equal(await pidOfStatus(), named);
    assert.ok(alive(named));
});

test('a second start says the daemon is already running and starts none', { timeout: 30_000 }, async () => {
    assert.notEqual(started, null);
    const ran = await desktop('start');
    assert.equal(ran.code, 0, ran.stderr);
    assert.equal(ran.stdout.trim(), `tab-recap: daemon already running (pid ${String(started)})`);
    await nap(SETTLE_MS);
    const log = readFileSync(join(state, 'daemon.log'), 'utf8');
    assert.equal(log.match(/ up, state in /gu)?.length, 1, 'exactly one daemon came up');
    assert.doesNotMatch(log, /another daemon is running/u, 'no second daemon was launched');
    assert.equal(await pidOfStatus(), started);
});

test('ensure leaves a running daemon alone', { timeout: 30_000 }, async () => {
    const ran = await desktop('ensure');
    assert.equal(ran.code, 0, ran.stderr);
    assert.equal(ran.stdout, '');
    assert.equal(await pidOfStatus(), started);
});

test('doc for a tab with no recap fails with exit 1 and prints nothing', { timeout: 30_000 }, async () => {
    const ran = await desktop('doc', 't-none');
    assert.equal(ran.code, 1);
    assert.equal(ran.stdout, '');
    assert.match(ran.stderr, /no recap for t-none/);
});

test('tab-recap-desktop commands are aliases of the one daemon', { timeout: 30_000 }, async () => {
    assert.notEqual(started, null);
    const pid = started as number;
    const ran = await desktop('stop');
    assert.equal(ran.code, 0, ran.stderr);
    assert.ok(existsSync(join(state, 'desktop', 'disabled')));
    await world.awaitGone(pid, { within: WITHIN });
    assert.equal(alive(pid), false);
    assert.equal((await desktop('ensure')).code, 0);
    const off = (await desktop('status')).stdout;
    assert.match(off, /desktop\s+off/);
    assert.match(off, /daemon\s+not running/);
    assert.equal(existsSync(join(state, 'desktop', 'daemon.pid')), false);
    assert.equal((await desktop('start')).code, 0);
    assert.equal(existsSync(join(state, 'desktop', 'disabled')), false);
    const next = await pidOfStatus();
    started = next;
    assert.notEqual(next, pid);
    assert.equal(existsSync(join(state, 'desktop', 'daemon.lock')), false);
    assert.equal(Number(readFileSync(join(state, 'daemon.lock'), 'utf8').split('\n')[0]), next);
    assert.equal(Number(readFileSync(join(state, 'daemon.pid'), 'utf8')), next);
});

test('refresh queues one refresh request for the tab in the store and says so', { timeout: 30_000 }, async () => {
    const ran = await desktop('refresh', 't-one');
    assert.equal(ran.code, 0, ran.stderr);
    assert.match(ran.stdout, /t-one/);
    const db = new Database(join(state, 'tab-recap.db'), { readonly: true });
    try {
        assert.deepEqual(db.prepare("SELECT kind, target FROM request WHERE target = 't-one'").all().map((row) => Object.assign({}, row)), [{ kind: 'refresh', target: 't-one' }]);
    } finally {
        db.close();
    }
});
