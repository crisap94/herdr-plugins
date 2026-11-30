import { after, afterEach, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { en } from '#src/i18n/en.ts';
import { processAlive } from '../../../bin/stop-marker.ts';
import { daemonWorld, type DaemonWorld, type Ran } from '../support/daemon-world.ts';

const PLUGIN = join(import.meta.dirname, '..', '..', '..');
const DESKTOP_ENTRY = join(PLUGIN, 'bin', 'tab-recap-desktop.ts');
const DECOY = "process.on('SIGTERM', () => { process.stdout.write('TERM\\n'); }); process.on('SIGINT', () => { process.stdout.write('INT\\n'); }); setInterval(() => {}, 1000); process.stdout.write('ready\\n');";
const WITHIN = 15_000;

interface Decoy {
    readonly child: ChildProcess;
    readonly pid: number;
    readonly heard: () => string;
    readonly exited: Promise<void>;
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
let decoys: Decoy[] = [];
let reap: string[] = [];

const startDecoy = async (): Promise<Decoy> => {
    const child = spawn(process.execPath, ['-e', DECOY], { cwd: PLUGIN, env, stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    const exited = new Promise<void>((resolve) => { child.on('exit', () => { resolve(); }); });
    await new Promise<void>((resolve) => {
        child.stdout.on('data', (chunk: Buffer) => {
            out += chunk.toString();
            if (out.includes('ready')) {
                resolve();
            }
        });
    });
    const decoy = { child, pid: child.pid ?? 0, heard: (): string => out.replace('ready\n', ''), exited };
    decoys.push(decoy);
    assert.equal(alive(decoy.pid), true);
    assert.equal(processAlive(decoy.pid), false);
    return decoy;
};

const desktop = (state: string, ...args: readonly string[]): Promise<Ran> => new Promise((resolve) => {
    const child = spawn(process.execPath, [DESKTOP_ENTRY, ...args], { cwd: PLUGIN, env: { ...env, TAB_RECAP_STATE: join(state, 'desktop') }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
    const timer = setTimeout(() => { child.kill('SIGKILL'); }, WITHIN);
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
});

const untouched = async (decoy: Decoy): Promise<void> => {
    await nap(300);
    assert.equal(alive(decoy.pid), true);
    assert.equal(decoy.child.signalCode, null);
    assert.equal(decoy.child.exitCode, null);
    assert.equal(decoy.heard(), '');
};

const endDaemon = async (pid: number): Promise<void> => {
    if (!alive(pid) || !processAlive(pid)) {
        return;
    }
    process.kill(pid, 'SIGTERM');
    for (let tries = 0; tries < 200 && alive(pid); tries += 1) {
        await nap(25);
    }
    if (alive(pid)) {
        process.kill(pid, 'SIGKILL');
    }
};

before(async () => {
    world = await daemonWorld();
    env = { ...world.env, HC_SOCKET: join(dirname(world.stateDir), 'hc-absent.sock') };
    temp = mkdtempSync(join(tmpdir(), 'e2e-92-'));
});

afterEach(async () => {
    for (const root of reap) {
        const pid = pidIn(root);
        if (pid !== null) {
            await endDaemon(pid);
        }
    }
    reap = [];
    for (const decoy of decoys) {
        if (alive(decoy.pid)) {
            decoy.child.kill('SIGKILL');
            await decoy.exited;
        }
    }
    decoys = [];
    rmSync(join(world.stateDir, 'daemon.pid'), { force: true });
    rmSync(join(world.stateDir, 'disabled'), { force: true });
});

after(async () => {
    await world.close();
    rmSync(temp, { recursive: true, force: true });
});

test('desktop ensure: a reused pid in daemon.pid is not a daemon, so a daemon is started', { timeout: 60_000 }, async () => {
    const state = mkdtempSync(join(temp, 'desktop-ensure-'));
    const decoy = await startDecoy();
    writeFileSync(join(state, 'daemon.pid'), `${decoy.pid}\n`);
    reap.push(state);
    const ran = await desktop(state, 'ensure');
    assert.equal(ran.code, 0, ran.stderr);
    const pid = Number(/daemon started \(pid (\d+)\)/.exec(ran.stdout)?.[1]);
    assert.equal(Number.isInteger(pid) && pid > 0 && pid !== decoy.pid, true, ran.stdout);
    await untouched(decoy);
});

test('desktop stop: a reused pid in daemon.pid gets no signal and stop reports idle', { timeout: 30_000 }, async () => {
    const state = mkdtempSync(join(temp, 'desktop-stop-'));
    const decoy = await startDecoy();
    writeFileSync(join(state, 'daemon.pid'), `${decoy.pid}\n`);
    const ran = await desktop(state, 'stop');
    assert.equal(ran.code, 0, ran.stderr);
    assert.equal(ran.stdout, `tab-recap: ${en.cli.offIdle}\n`);
    await untouched(decoy);
});

test('plugin status: a reused pid in daemon.pid is reported as not running', { timeout: 30_000 }, async () => {
    const decoy = await startDecoy();
    writeFileSync(join(world.stateDir, 'daemon.pid'), `${decoy.pid}\n`);
    const ran = await world.command('status');
    assert.equal(ran.code, 0, ran.stderr);
    assert.match(ran.stdout, /^daemon {3}not running$/m);
    assert.equal(ran.stdout.includes(`pid ${decoy.pid}`), false, ran.stdout);
    await untouched(decoy);
});

test('plugin stop: a reused pid in daemon.pid gets no signal and stop reports idle', { timeout: 30_000 }, async () => {
    const decoy = await startDecoy();
    writeFileSync(join(world.stateDir, 'daemon.pid'), `${decoy.pid}\n`);
    const ran = await world.command('stop');
    assert.equal(ran.code, 0, ran.stderr);
    assert.equal(ran.stdout, `tab-recap: ${en.cli.offIdle}\n`);
    await untouched(decoy);
});
