import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, linkSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { instant, must, textOf, type Instant, type Text } from '@stateforge-labs/session-ledger';
import { DaemonLock, type Liveness, type LockAnswer } from '#src/adapters/os/daemon-lock.ts';
import { Pidfile } from '#src/adapters/os/pidfile.ts';
import { codeVersion } from '#src/adapters/os/plugin-version.ts';
import { parsePid, type Pid } from '#src/recap/domain/pid.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { daemonWorld, type DaemonWorld } from '../support/daemon-world.ts';

const PLUGIN = join(import.meta.dirname, '..', '..', '..');
const FAKE_DAEMON = join(PLUGIN, 'test', 'fixtures', 'unify', 'daemon', 'launch.mjs');
const LOCK_RACE = join(PLUGIN, 'test', 'fixtures', 'unify', 'lock-race', 'daemon', 'launch.mjs');
const BOOT_ID = '/proc/sys/kernel/random/boot_id';
const OTHER_BOOT = '00000000-0000-0000-0000-000000000000';

const pidOf = (value: number): Pid => must(parsePid(value));
const deadOnly = (dead: readonly number[]) => (pid: Pid): Liveness => (dead.includes(pid) ? 'dead' : 'live');
const bootB = (): Text => textOf('b');
const alive = (pid: number): boolean => {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
};
const nap = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });
const deadPid = (): number => {
    const ran = spawnSync(process.execPath, ['-e', ''], { env: { PATH: '' } });
    return ran.pid;
};
const lockText = (pid: number, startedAt: number, bootId: string, version = ''): string => `${pid}\n${version}\n${startedAt}\n${bootId}\n`;
const staleNames = (root: string): string[] => readdirSync(root).filter((name) => name.startsWith('daemon.lock.stale.'));
const holderPid = (answer: LockAnswer): number | null => (answer.kind === 'held' ? answer.holder?.pid ?? null : null);

let roots: string[] = [];
let children: ChildProcess[] = [];
const tempRoot = (): string => {
    const root = mkdtempSync(join(tmpdir(), 'daemon-lock-'));
    roots.push(root);
    return root;
};
const lines = (child: ChildProcess, count: number): Promise<string[]> => new Promise((resolve) => {
    let text = '';
    child.stdout?.on('data', (chunk: Buffer) => {
        text += chunk.toString();
        const seen = text.split('\n').filter((line) => line !== '');
        if (seen.length >= count) {
            resolve(seen);
        }
    });
});
const exitOf = (child: ChildProcess): Promise<number | null> => new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
        resolve(child.exitCode);
        return;
    }
    child.on('exit', (code) => { resolve(code); });
});

let world: DaemonWorld;
let reusedWorld: DaemonWorld;

before(async () => {
    const sockets = tempRoot();
    world = await daemonWorld({ env: { HC_SOCKET: join(sockets, 'hc-absent.sock') } });
    reusedWorld = await daemonWorld({ env: { HC_SOCKET: join(sockets, 'hc-absent.sock') } });
});

after(async () => {
    for (const child of children) {
        if (child.pid !== undefined && alive(child.pid)) {
            child.kill('SIGKILL');
        }
    }
    children = [];
    await world.close();
    await reusedWorld.close();
    for (const root of roots) {
        rmSync(root, { recursive: true, force: true });
    }
    roots = [];
});

test('two concurrent ensures start one daemon', { timeout: 60_000 }, async () => {
    const ran = await Promise.all([world.command('ensure'), world.command('ensure')]);
    for (const one of ran) {
        assert.equal(one.code, 0, one.stderr);
    }
    const up = await world.awaitLog(/daemon (\d+) up, state in /);
    const upPid = Number(/daemon (\d+) up/.exec(up.line)?.[1]);
    const started = ran.flatMap((one) => [...one.stdout.matchAll(/daemon started \(pid (\d+)\)/g)].map((found) => Number(found[1])));
    assert.ok(started.includes(upPid), JSON.stringify(ran));
    for (const other of started.filter((pid) => pid !== upPid)) {
        await world.awaitGone(other);
        assert.match(world.log(), new RegExp(`another daemon is running \\(pid ${upPid}\\)`));
    }
    await nap(500);
    assert.equal(world.log().match(/daemon \d+ up, state in /g)?.length, 1);
    assert.equal(new DaemonLock(fsPathOf(world.stateDir)).holder()?.pid, upPid);
    assert.equal(world.pidfile().pid, upPid);
});

test('the daemon still writes daemon.pid and daemon.version for old starters', { timeout: 30_000 }, () => {
    const holder = new DaemonLock(fsPathOf(world.stateDir)).holder();
    assert.notEqual(holder, null);
    assert.equal(world.pidfile().pid, holder?.pid);
    assert.equal(world.pidfile().version, codeVersion());
    assert.equal(holder?.version, codeVersion());
});

test('stopping releases the lock and the pidfile', { timeout: 30_000 }, async () => {
    const running = world.pidfile().pid;
    assert.notEqual(running, null);
    const ran = await world.stop();
    assert.equal(ran.code, 0, ran.stderr);
    assert.equal(existsSync(join(world.stateDir, 'daemon.lock')), false);
    assert.equal(existsSync(join(world.stateDir, 'daemon.pid')), false);
});

test('a live lock is never overwritten', () => {
    const root = tempRoot();
    const lock = new DaemonLock(fsPathOf(root), { alive: deadOnly([]), bootId: bootB });
    assert.deepEqual(lock.acquire(pidOf(101), null), { kind: 'acquired' });
    const second = lock.acquire(pidOf(102), null);
    assert.equal(second.kind, 'held');
    assert.equal(holderPid(second), 101);
    assert.equal(readFileSync(join(root, 'daemon.lock'), 'utf8').split('\n')[0], '101');
});

test('two starters on a stale lock, interleaved: one takes it over', () => {
    const root = tempRoot();
    writeFileSync(join(root, 'daemon.lock'), lockText(7, 1_000, 'b'));
    const deps = { alive: deadOnly([7]), bootId: bootB };
    let b: LockAnswer | null = null;
    let ran = 0;
    const starterB = new DaemonLock(fsPathOf(root), deps);
    const starterA = new DaemonLock(fsPathOf(root), {
        ...deps,
        afterStaleRead: (): void => {
            if (ran === 0) {
                ran += 1;
                b = starterB.acquire(pidOf(102), null);
            }
        },
    });
    const a = starterA.acquire(pidOf(101), null);
    assert.deepEqual(b, { kind: 'acquired' });
    assert.equal(a.kind, 'held');
    assert.equal(holderPid(a), 102);
    const content = readFileSync(join(root, 'daemon.lock'), 'utf8');
    assert.equal(content.split('\n')[0], '102');
    assert.deepEqual(staleNames(root), []);
});

test('a starter that finds the dead lock already claimed backs off', () => {
    const root = tempRoot();
    const t = 5_000;
    const text = lockText(7, t, 'b');
    writeFileSync(join(root, 'daemon.lock'), text);
    const lock = new DaemonLock(fsPathOf(root), {
        alive: deadOnly([7]),
        bootId: bootB,
        afterStaleRead: (): void => { linkSync(join(root, 'daemon.lock'), join(root, `daemon.lock.stale.7-${t}`)); },
    });
    const answer = lock.acquire(pidOf(101), null);
    assert.deepEqual(answer, { kind: 'held', holder: null });
    assert.equal(readFileSync(join(root, 'daemon.lock'), 'utf8'), text);
    assert.deepEqual(readdirSync(root).toSorted(), ['daemon.lock', `daemon.lock.stale.7-${t}`]);
});

test('a leftover stale name older than 10 s is cleared', () => {
    const root = tempRoot();
    const t = 9_000;
    writeFileSync(join(root, 'daemon.lock'), lockText(7, t, 'b'));
    linkSync(join(root, 'daemon.lock'), join(root, `daemon.lock.stale.7-${t}`));
    const ctime = statSync(join(root, `daemon.lock.stale.7-${t}`)).ctimeMs;
    const lock = new DaemonLock(fsPathOf(root), { alive: deadOnly([7]), bootId: bootB, now: (): Instant => instant(Math.trunc(ctime) + 11_000) });
    assert.deepEqual(lock.acquire(pidOf(101), null), { kind: 'acquired' });
    assert.deepEqual(staleNames(root), []);
    assert.equal(lock.holder()?.pid, 101);
});

test('a lock still being written, under 10 s old, is held', () => {
    const root = tempRoot();
    writeFileSync(join(root, 'daemon.lock'), '');
    const written = Math.trunc(statSync(join(root, 'daemon.lock')).mtimeMs);
    const lock = new DaemonLock(fsPathOf(root), { alive: deadOnly([]), bootId: bootB, now: (): Instant => instant(written + 1_000) });
    assert.deepEqual(lock.acquire(pidOf(101), null), { kind: 'held', holder: null });
    assert.equal(readFileSync(join(root, 'daemon.lock'), 'utf8'), '');
    assert.deepEqual(staleNames(root), []);
});

test('an unfinished lock older than 10 s is taken over', () => {
    const root = tempRoot();
    writeFileSync(join(root, 'daemon.lock'), 'not a lock');
    const written = Math.trunc(statSync(join(root, 'daemon.lock')).mtimeMs);
    const lock = new DaemonLock(fsPathOf(root), { alive: deadOnly([]), bootId: bootB, now: (): Instant => instant(written + 11_000) });
    assert.deepEqual(lock.acquire(pidOf(101), null), { kind: 'acquired' });
    assert.equal(lock.holder()?.pid, 101);
    assert.deepEqual(staleNames(root), []);
});

test('the daemon waits for a lock that is still being written', { timeout: 30_000 }, async () => {
    const root = tempRoot();
    const path = join(root, 'daemon.lock');
    writeFileSync(path, '');
    const remover = spawn(process.execPath, ['-e', 'setTimeout(() => { require("node:fs").rmSync(process.env.LOCK_PATH); }, 1000)'], { env: { ...world.env, LOCK_PATH: path }, stdio: 'ignore' });
    children.push(remover);
    const started = Date.now();
    assert.equal(new Pidfile(fsPathOf(root)).lock(pidOf(process.pid), null), null);
    assert.ok(Date.now() - started >= 500);
    assert.equal(new DaemonLock(fsPathOf(root)).holder()?.pid, process.pid);
    await exitOf(remover);
});

test('a live legacy daemon.pid without a lock keeps a new daemon out', { timeout: 30_000 }, async () => {
    const root = tempRoot();
    const fake = spawn(process.execPath, [FAKE_DAEMON], { cwd: PLUGIN, env: { ...world.env, FAKE_ROOT: root }, stdio: ['ignore', 'pipe', 'inherit'] });
    children.push(fake);
    await lines(fake, 1);
    const fakePid = fake.pid ?? 0;
    assert.equal(readFileSync(join(root, 'daemon.pid'), 'utf8').trim(), String(fakePid));
    assert.equal(new Pidfile(fsPathOf(root)).lock(pidOf(process.pid), null), fakePid);
    assert.equal(existsSync(join(root, 'daemon.lock')), false);
    assert.equal(alive(fakePid), true);
    fake.kill('SIGKILL');
    await exitOf(fake);
});

test('eight processes on a stale lock: one takes it over', { timeout: 60_000 }, async () => {
    const root = tempRoot();
    const boot = readFileSync(BOOT_ID, 'utf8').trim();
    writeFileSync(join(root, 'daemon.lock'), lockText(deadPid(), 1_000, boot));
    const racers = Array.from({ length: 8 }, () => spawn(process.execPath, [LOCK_RACE], { cwd: PLUGIN, env: { ...world.env, FAKE_ROOT: root }, stdio: ['ignore', 'pipe', 'inherit'] }));
    children.push(...racers);
    const said = (await Promise.all(racers.map((child) => lines(child, 1)))).map((seen) => seen[0]);
    const winners = racers.filter((_, at) => said[at] === 'acquired');
    assert.equal(winners.length, 1, said.join(','));
    assert.equal(said.filter((line) => line === 'held').length, 7, said.join(','));
    assert.equal(new DaemonLock(fsPathOf(root)).holder()?.pid, winners[0]?.pid);
    assert.deepEqual(staleNames(root), []);
    for (const child of racers) {
        child.kill('SIGTERM');
    }
    await Promise.all(racers.map(exitOf));
});

test('a reused pid is not a holder', { timeout: 60_000 }, async () => {
    const boot = readFileSync(BOOT_ID, 'utf8').trim();
    assert.notEqual(boot, '');
    const idle = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { env: reusedWorld.env, stdio: 'ignore' });
    children.push(idle);
    const idlePid = idle.pid ?? 0;
    assert.ok(idlePid > 0);
    writeFileSync(join(reusedWorld.stateDir, 'daemon.lock'), lockText(idlePid, Date.now(), boot, codeVersion() ?? ''));
    writeFileSync(join(reusedWorld.stateDir, 'daemon.pid'), `${idlePid}\n`);
    const read = new DaemonLock(fsPathOf(reusedWorld.stateDir)).holder();
    if (read === null) {
        assert.fail('the written lock does not read back');
    }
    assert.equal(read.bootId, boot);
    assert.equal(read.pid, idlePid);
    assert.equal(alive(idlePid), true);
    const ran = await reusedWorld.command('start');
    assert.equal(ran.code, 0, ran.stderr);
    const started = Number(/daemon started \(pid (\d+)\)/.exec(ran.stdout)?.[1]);
    assert.ok(started > 0, ran.stdout);
    await reusedWorld.awaitLog(new RegExp(`daemon ${started} up, state in `));
    assert.equal(new DaemonLock(fsPathOf(reusedWorld.stateDir)).holder()?.pid, started);
    assert.equal(alive(idlePid), true);
    assert.equal(idle.signalCode, null);
    idle.kill('SIGKILL');
    await exitOf(idle);
});

test('a lock from another boot is stale', { timeout: 30_000 }, async () => {
    const root = tempRoot();
    const fake = spawn(process.execPath, [FAKE_DAEMON], { cwd: PLUGIN, env: { ...world.env, FAKE_ROOT: root }, stdio: ['ignore', 'pipe', 'inherit'] });
    children.push(fake);
    await lines(fake, 1);
    const fakePid = fake.pid ?? 0;
    writeFileSync(join(root, 'daemon.lock'), lockText(fakePid, Date.now(), OTHER_BOOT));
    assert.deepEqual(new DaemonLock(fsPathOf(root)).acquire(pidOf(process.pid), null), { kind: 'acquired' });
    assert.equal(alive(fakePid), true);
    assert.equal(fake.signalCode, null);
    fake.kill('SIGKILL');
    await exitOf(fake);
});
