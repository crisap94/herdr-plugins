import { after, afterEach, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { must, parseText } from '@stateforge-labs/session-ledger';
import { en } from '#src/i18n/en.ts';
import { parsePid } from '#src/recap/domain/pid.ts';
import { ensureDaemon, exitCodeOf, type EnsureDeps, type EnsureOptions } from '../../../bin/ensure-daemon.ts';
import { processAlive } from '../../../bin/stop-marker.ts';
import { daemonWorld, type DaemonWorld } from '../support/daemon-world.ts';

const PLUGIN = join(import.meta.dirname, '..', '..', '..');
const FAKE = join(PLUGIN, 'test', 'fixtures', 'unify', 'daemon', 'launch.mjs');
const FAKE_DESKTOP = join(PLUGIN, 'test', 'fixtures', 'unify', 'daemon', 'launch-desktop.mjs');
const LAUNCHER = join(PLUGIN, 'src', 'daemon', 'launch.mjs');
const DESKTOP_ENTRY = join(PLUGIN, 'bin', 'tab-recap-desktop.ts');
const WEDGED_BACK_MS = 181_000;
const WITHIN = 15_000;

interface Fake {
    readonly child: ChildProcess;
    readonly pid: number;
    readonly exited: Promise<{ readonly code: number | null; readonly signal: NodeJS.Signals | null }>;
}

interface Ran {
    readonly code: number | null;
    readonly stdout: string;
    readonly stderr: string;
}

const nap = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });
const alive = (pid: number): boolean => {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
};
const pidIn = (root: string): number | null => {
    try {
        const pid = Number(readFileSync(join(root, 'daemon.pid'), 'utf8').trim());
        return Number.isInteger(pid) && pid > 0 ? pid : null;
    } catch {
        return null;
    }
};

let world: DaemonWorld;
let env: Record<string, string>;
let temp: string;
let fakes: Fake[] = [];
let reap: string[] = [];

const startFake = async (root: string, extra: Readonly<Record<string, string>>, script = FAKE): Promise<Fake> => {
    const child = spawn(process.execPath, [script], { cwd: PLUGIN, env: { ...env, FAKE_ROOT: root, ...extra }, stdio: ['ignore', 'pipe', 'inherit'] });
    const exited = new Promise<{ readonly code: number | null; readonly signal: NodeJS.Signals | null }>((resolve) => { child.on('exit', (code, signal) => { resolve({ code, signal }); }); });
    await new Promise<void>((resolve) => { child.stdout.on('data', (chunk: Buffer) => { if (chunk.toString().includes('ready')) { resolve(); } }); });
    const fake = { child, pid: child.pid ?? 0, exited };
    fakes.push(fake);
    return fake;
};

const wedge = (root: string): void => {
    const old = new Date(Date.now() - WEDGED_BACK_MS);
    writeFileSync(join(root, 'daemon.beat'), `${old.getTime()}\n`);
    utimesSync(join(root, 'daemon.beat'), old, old);
};

const captured = (): { readonly out: string[]; readonly err: string[]; readonly log: EnsureDeps['log'] } => {
    const out: string[] = [];
    const err: string[] = [];
    return { out, err, log: (line, to) => { (to === 'stdout' ? out : err).push(line); } };
};

const options = (root: string, overrides: Partial<EnsureOptions>): EnsureOptions => ({
    root, launcher: LAUNCHER, mode: 'keep', env: { ...env, TAB_RECAP_STATE: root }, markerRoots: [], wedged: 'announce', makeRoot: false, markers: 'check', messages: en.cli, ...overrides,
});

const desktop = (state: string, ...args: readonly string[]): Promise<Ran> => new Promise((resolve) => {
    const child = spawn(process.execPath, [DESKTOP_ENTRY, ...args], { cwd: PLUGIN, env: { ...env, TAB_RECAP_STATE: join(state, 'desktop') }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
    const timer = setTimeout(() => { child.kill('SIGKILL'); }, WITHIN);
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
});

const endDaemon = async (pid: number): Promise<void> => {
    if (!alive(pid)) {
        return;
    }
    process.kill(pid, 'SIGTERM');
    for (let tries = 0; tries < 200 && alive(pid); tries += 1) {
        await nap(25);
    }
    if (alive(pid)) {
        process.kill(pid, 'SIGKILL');
        for (let tries = 0; tries < 200 && alive(pid); tries += 1) {
            await nap(25);
        }
    }
    assert.throws(() => { process.kill(pid, 0); });
};

const upIn = async (root: string, besides: number): Promise<number> => {
    const deadline = Date.now() + WITHIN;
    while (Date.now() < deadline) {
        const log = ((): string => { try { return readFileSync(join(root, 'daemon.log'), 'utf8'); } catch { return ''; } })();
        const found = [...log.matchAll(/daemon (\d+) up, state in /g)].at(-1);
        const pid = found === undefined ? null : Number(found[1]);
        if (pid !== null && pid !== besides && pidIn(root) === pid) {
            return pid;
        }
        await nap(50);
    }
    throw new Error(`no daemon came up in ${root}`);
};

before(async () => {
    world = await daemonWorld();
    env = { ...world.env, HC_SOCKET: join(dirname(world.stateDir), 'hc-absent.sock') };
    temp = mkdtempSync(join(tmpdir(), 'e2e-91-'));
});

afterEach(async () => {
    for (const root of reap) {
        const pid = pidIn(root);
        if (pid !== null) {
            await endDaemon(pid);
        }
    }
    reap = [];
    for (const fake of fakes) {
        if (alive(fake.pid)) {
            fake.child.kill('SIGKILL');
            await fake.exited;
        }
    }
    fakes = [];
});

after(async () => {
    await world.close();
    rmSync(temp, { recursive: true, force: true });
});

test('replace: a live legacy daemon.pid without a lock is stopped, then the new daemon starts', { timeout: 60_000 }, async () => {
    reap.push(world.stateDir);
    const fake = await startFake(world.stateDir, { FAKE_STOP_MS: '300' });
    const said = captured();
    const ensured = await ensureDaemon(options(world.stateDir, { mode: 'replace', deps: { log: said.log } }));
    assert.equal(ensured, 'started', said.err.join('\n'));
    const exit = await fake.exited;
    assert.deepEqual(exit, { code: 0, signal: null });
    const pid = Number(/daemon started \(pid (\d+)\)/.exec(said.out.join('\n'))?.[1]);
    assert.equal(await upIn(world.stateDir, fake.pid), pid);
    assert.equal(existsSync(join(world.stateDir, 'daemon.stopping')), false);
});

test('keep: a live legacy daemon is left alone', { timeout: 30_000 }, async () => {
    const root = mkdtempSync(join(temp, 'keep-'));
    const fake = await startFake(root, { FAKE_STOP_MS: '300' });
    const said = captured();
    const ensured = await ensureDaemon(options(root, { deps: { log: said.log, spawn: () => { throw new Error('keep must not spawn'); } } }));
    assert.equal(ensured, 'running');
    assert.deepEqual(said.out, [`tab-recap: ${en.cli.daemonRunning(must(parsePid(fake.pid)))}`]);
    await nap(500);
    assert.equal(alive(fake.pid), true);
    assert.equal(fake.child.exitCode, null);
});

test('a daemon that ignores SIGTERM is never killed', { timeout: 30_000 }, async () => {
    const root = mkdtempSync(join(temp, 'ignores-'));
    const fake = await startFake(root, { FAKE_STOP_MS: '-1', FAKE_BEAT: 'on' });
    const said = captured();
    const sent: string[] = [];
    let clock = Date.now();
    const ensured = await ensureDaemon(options(root, {
        mode: 'replace',
        deps: {
            log: said.log,
            now: () => clock,
            sleep: async (ms) => { clock += ms; await nap(1); },
            kill: (pid, signal) => { sent.push(signal); process.kill(pid, signal); },
            spawn: () => { throw new Error('a closing daemon must not get a second writer'); },
        },
    }));
    assert.equal(ensured, 'stopping');
    assert.equal(exitCodeOf(ensured), 1);
    assert.deepEqual(said.err, [`tab-recap: 1 — ${en.cli.daemonStillStopping}`]);
    assert.deepEqual(sent, ['SIGTERM']);
    await nap(300);
    assert.equal(alive(fake.pid), true);
    assert.equal(fake.child.signalCode, null);
    assert.equal(readFileSync(join(root, 'daemon.stopping'), 'utf8').trim(), String(fake.pid));
});

test('a wedged daemon is killed', { timeout: 60_000 }, async () => {
    reap.push(world.stateDir);
    const fake = await startFake(world.stateDir, { FAKE_BEAT: 'off' });
    wedge(world.stateDir);
    const said = captured();
    const ensured = await ensureDaemon(options(world.stateDir, { deps: { log: said.log } }));
    assert.equal(ensured, 'started');
    assert.deepEqual(await fake.exited, { code: null, signal: 'SIGKILL' });
    assert.equal(said.out[0], `tab-recap: ${en.cli.daemonWedged(must(parsePid(fake.pid)))}`);
    const pid = Number(/daemon started \(pid (\d+)\)/.exec(said.out.join('\n'))?.[1]);
    assert.equal(await upIn(world.stateDir, fake.pid), pid);
});

test('a daemon is SIGKILLed only once its beat is more than 180 s old', { timeout: 30_000 }, async () => {
    const root = mkdtempSync(join(temp, 'beat-age-'));
    const fake = await startFake(root, { FAKE_BEAT: 'off' });
    const beat = new Date(Date.now() - 1_000);
    writeFileSync(join(root, 'daemon.beat'), `${beat.getTime()}\n`);
    utimesSync(join(root, 'daemon.beat'), beat, beat);
    const beatAt = statSync(join(root, 'daemon.beat')).mtimeMs;
    const ensureAt = async (age: number): Promise<{ readonly ensured: string; readonly sent: readonly string[] }> => {
        const sent: string[] = [];
        const said = captured();
        const ensured = await ensureDaemon(options(root, {
            deps: {
                log: said.log,
                now: () => beatAt + age,
                kill: (pid, signal) => { sent.push(`${pid} ${signal}`); },
                spawn: () => ({ pid: 4_000_000, unref: (): void => {} }),
            },
        }));
        return { ensured, sent };
    };
    for (const age of [0, 1_000, 60_000, 179_000, 180_000]) {
        assert.deepEqual(await ensureAt(age), { ensured: 'running', sent: [] }, `beat ${age} ms old`);
    }
    assert.deepEqual(await ensureAt(180_001), { ensured: 'started', sent: [`${fake.pid} SIGKILL`] });
    assert.equal(alive(fake.pid), true);
});

test('the desktop launcher counts as a daemon',{ timeout: 30_000 }, async () => {
    const root = mkdtempSync(join(temp, 'desktop-launcher-'));
    const fake = await startFake(root, { FAKE_STOP_MS: '100' }, FAKE_DESKTOP);
    assert.equal(processAlive(fake.pid), true);
    const sent: string[] = [];
    const said = captured();
    const ensured = await ensureDaemon(options(root, {
        mode: 'replace',
        deps: {
            log: said.log,
            kill: (pid, signal) => { sent.push(`${pid} ${signal}`); process.kill(pid, signal); },
            spawn: () => ({ pid: 4_000_000, unref: (): void => {} }),
        },
    }));
    assert.equal(ensured, 'started');
    assert.deepEqual(sent, [`${fake.pid} SIGTERM`]);
    assert.deepEqual(await fake.exited, { code: 0, signal: null });
});

test('the desktop starter kills a wedged daemon without a message', { timeout: 60_000 }, async () => {
    const state = join(temp, 'desktop');
    rmSync(state, { recursive: true, force: true });
    mkdirSync(state, { recursive: true });
    const fake = await startFake(state, { FAKE_BEAT: 'off' }, FAKE_DESKTOP);
    reap.push(state);
    wedge(state);
    const ran = await desktop(state, 'start');
    assert.equal(ran.code, 0, ran.stderr);
    assert.deepEqual(await fake.exited, { code: null, signal: 'SIGKILL' });
    const pid = Number(/daemon started \(pid (\d+)\)/.exec(ran.stdout)?.[1]);
    assert.equal(ran.stdout, `tab-recap: ${en.cli.daemonStarted(must(parseText(String(pid))), must(parseText(join(state, 'daemon.log'))))}\n`);
    assert.equal(ran.stdout.includes('was stuck'), false);
    await upIn(state, fake.pid);
});

test('the desktop ensure never kills on a stale beat', { timeout: 30_000 }, async () => {
    const state = mkdtempSync(join(temp, 'desktop-ensure-'));
    const fake = await startFake(state, { FAKE_BEAT: 'off' }, FAKE_DESKTOP);
    wedge(state);
    const ran = await desktop(state, 'ensure');
    assert.equal(ran.code, 0, ran.stderr);
    assert.equal(ran.stdout, '');
    await nap(300);
    assert.equal(alive(fake.pid), true);
    assert.equal(fake.child.signalCode, null);
    assert.equal(fake.child.exitCode, null);
});

test('the desktop start creates its state dir', { timeout: 60_000 }, async () => {
    const state = join(temp, 'new', 'desktop');
    assert.equal(existsSync(state), false);
    reap.push(state);
    const ran = await desktop(state, 'start');
    assert.equal(ran.code, 0, ran.stderr);
    assert.equal(existsSync(state), true);
    assert.equal(ran.stdout.match(/daemon started \(pid \d+\)/g)?.length, 1, ran.stdout);
    const pid = Number(/daemon started \(pid (\d+)\)/.exec(ran.stdout)?.[1]);
    assert.equal(await upIn(state, 0), pid);
});
