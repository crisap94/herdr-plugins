import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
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
import { FakeProcessTable, processRow } from '#test/support/fake-process-table.ts';

const FAKE_DAEMON_COMMAND = 'plugin/daemon/launch.mjs';
const BOOT_ID = '/proc/sys/kernel/random/boot_id';
const OTHER_BOOT = '00000000-0000-0000-0000-000000000000';

const pidOf = (value: number): Pid => must(parsePid(value));
const deadOnly = (dead: readonly number[]) => (pid: Pid): Liveness => (dead.includes(pid) ? 'dead' : 'live');
const bootB = (): Text => textOf('b');
const nap = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });
const lockText = (pid: number, startedAt: number, bootId: string, version = ''): string => `${pid}\n${version}\n${startedAt}\n${bootId}\n`;
const staleNames = (root: string): string[] => readdirSync(root).filter((name) => name.startsWith('daemon.lock.stale.'));
const holderPid = (answer: LockAnswer): number | null => (answer.kind === 'held' ? answer.holder?.pid ?? null : null);

let roots: string[] = [];
const tempRoot = (): string => {
    const root = mkdtempSync(join(tmpdir(), 'daemon-lock-'));
    roots.push(root);
    return root;
};

let world: DaemonWorld;

before(async () => {
    const sockets = tempRoot();
    world = await daemonWorld({ env: { HC_SOCKET: join(sockets, 'hc-absent.sock') } });
});

after(async () => {
    await world.close();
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

test('the daemon waits for a lock that is still being written', () => {
    const root = tempRoot();
    const path = join(root, 'daemon.lock');
    writeFileSync(path, '');
    let clock = 0;
    let pauses = 0;
    const pidfile = new Pidfile(fsPathOf(root), {
        table: new FakeProcessTable(),
        now: (): Instant => instant(clock),
        pause: (span): void => {
            pauses += 1;
            clock += span;
            rmSync(path, { force: true });
        },
    });
    assert.equal(pidfile.lock(pidOf(process.pid), null), null);
    assert.equal(pauses, 1);
    assert.equal(new DaemonLock(fsPathOf(root)).holder()?.pid, process.pid);
});

test('a live legacy daemon.pid without a lock keeps a new daemon out', () => {
    const root = tempRoot();
    const table = new FakeProcessTable([processRow(4242, `bun ${FAKE_DAEMON_COMMAND}`)]);
    writeFileSync(join(root, 'daemon.pid'), '4242\n');
    assert.equal(new Pidfile(fsPathOf(root), { table }).lock(pidOf(process.pid), null), 4242);
    assert.equal(existsSync(join(root, 'daemon.lock')), false);
    assert.equal(table.alive(pidOf(4242)), 'live');
});

test('a reused pid is not a holder', () => {
    const root = tempRoot();
    const boot = readFileSync(BOOT_ID, 'utf8').trim();
    assert.notEqual(boot, '');
    const table = new FakeProcessTable([processRow(4343, 'bun -e setInterval(()=>{},1000)')]);
    writeFileSync(join(root, 'daemon.lock'), lockText(4343, Date.now(), boot, codeVersion() ?? ''));
    writeFileSync(join(root, 'daemon.pid'), '4343\n');
    const lock = new DaemonLock(fsPathOf(root), { table });
    assert.equal(lock.holder()?.pid, 4343);
    assert.equal(lock.holder()?.bootId, boot);
    assert.deepEqual(lock.acquire(pidOf(4444), null), { kind: 'acquired' });
    assert.equal(lock.holder()?.pid, 4444);
    assert.equal(table.alive(pidOf(4343)), 'live');
});

test('a lock from another boot is stale', () => {
    const root = tempRoot();
    const table = new FakeProcessTable([processRow(4545, `bun ${FAKE_DAEMON_COMMAND}`)]);
    writeFileSync(join(root, 'daemon.lock'), lockText(4545, Date.now(), OTHER_BOOT));
    assert.deepEqual(new DaemonLock(fsPathOf(root), { table }).acquire(pidOf(process.pid), null), { kind: 'acquired' });
    assert.equal(table.alive(pidOf(4545)), 'live');
});
