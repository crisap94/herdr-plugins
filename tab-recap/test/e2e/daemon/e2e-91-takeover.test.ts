import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { duration, must, parseText, textOf } from '@stateforge-labs/session-ledger';
import { en } from '#src/i18n/en.ts';
import { es } from '#src/i18n/es.ts';
import { codeVersion } from '#src/adapters/os/plugin-version.ts';
import { Pidfile } from '#src/adapters/os/pidfile.ts';
import { daemonLiveness } from '#src/adapters/os/process-table.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { parsePid, type Pid } from '#src/recap/domain/pid.ts';
import { configOf } from '#src/daemon/config-of.ts';
import { readerOf } from '#test/fakes/environment.ts';
import { ensureDaemon, exitCodeOf, type EnsureDeps, type EnsureOptions } from '../../../bin/ensure-daemon.ts';
import { systemDeps } from '../../../bin/cli-ports.ts';
import { runCommand } from '../../../bin/run-command.ts';
import { isDaemonCommand } from '../../../bin/stop-marker.ts';
import { FakeProcessTable, processRow } from '../../support/fake-process-table.ts';
import { lineOf } from '#test/support/launch-line.ts';

const OLD = 4242;
const NEW = 5151;
const WEDGED_BACK_MS = 181_000;
const LEGACY = '/usr/bin/bun /x/tab-recap/src/daemon/launch.mjs';
const DESKTOP_LAUNCHER = '/usr/bin/bun /x/tab-recap/src/daemon/launch-desktop.mjs';
const temp = mkdtempSync(join(tmpdir(), 'e2e-91-'));

after(() => {
    rmSync(temp, { recursive: true, force: true });
});

const pidOf = (value: number): Pid => must(parsePid(value));

type OnKill = (pid: number, signal: NodeJS.Signals, table: FakeProcessTable) => void;

interface World {
    readonly root: string;
    readonly table: FakeProcessTable;
    readonly clock: { now: number };
    readonly kills: string[];
    readonly spawns: string[];
    readonly out: string[];
    readonly err: string[];
    readonly deps: Partial<EnsureDeps>;
}

const exitsOnTerm: OnKill = (pid, signal, table) => { if (signal === 'SIGTERM') { table.exit(pidOf(pid)); } };
const exitsOnKill: OnKill = (pid, signal, table) => { if (signal === 'SIGKILL') { table.exit(pidOf(pid)); } };
const survives: OnKill = () => undefined;

function world(name: string, command: string | null, onKill: OnKill): World {
    const root = mkdtempSync(join(temp, `${name}-`));
    const table = new FakeProcessTable(command === null ? [] : [processRow(OLD, command)]);
    if (command !== null) {
        writeFileSync(join(root, 'daemon.pid'), `${OLD}\n`);
    }
    const clock = { now: Date.now() };
    const kills: string[] = [];
    const spawns: string[] = [];
    const out: string[] = [];
    const err: string[] = [];
    const deps: Partial<EnsureDeps> = {
        alive: (pid) => table.alive(pidOf(pid)) === 'live',
        cmdline: (pid) => table.command(pidOf(pid)) ?? '',
        sleep: (ms) => { clock.now += ms; return Promise.resolve(); },
        now: () => clock.now,
        kill: (pid, signal) => { kills.push(`${pid} ${signal}`); onKill(pid, signal, table); },
        spawn: (_command, args) => { spawns.push(args.join(' ')); return { pid: NEW, unref: (): void => undefined }; },
        log: (line, to) => { (to === 'stdout' ? out : err).push(line); },
        scope: ({ line }) => ({ line, scoping: 'off' }),
    };
    return { root, table, clock, kills, spawns, out, err, deps };
}

const options = (w: World, overrides: Partial<EnsureOptions> = {}): EnsureOptions => ({
    root: w.root, line: lineOf(process.execPath, ['/x/tab-recap/src/daemon/launch.mjs']), mode: 'keep', env: { TAB_RECAP_STATE: w.root }, markerRoots: [], wedged: 'announce', makeRoot: false, markers: 'check', messages: en.cli, deps: w.deps, ...overrides,
});

const wedge = (root: string): void => {
    const old = new Date(Date.now() - WEDGED_BACK_MS);
    writeFileSync(join(root, 'daemon.beat'), `${old.getTime()}\n`);
    utimesSync(join(root, 'daemon.beat'), old, old);
};

const startedLine = (w: World): string => `tab-recap: ${en.cli.daemonStarted(must(parseText(String(NEW))), must(parseText(join(w.root, 'daemon.log'))))}`;

test('replace: a live legacy daemon.pid without a lock is stopped, then the new daemon starts', async () => {
    const w = world('replace', LEGACY, exitsOnTerm);
    assert.equal(await ensureDaemon(options(w, { mode: 'replace' })), 'started', w.err.join('\n'));
    assert.deepEqual(w.kills, [`${OLD} SIGTERM`]);
    assert.equal(w.spawns.length, 1);
    assert.deepEqual(w.out, [startedLine(w)]);
    assert.equal(existsSync(join(w.root, 'daemon.stopping')), false);
});

test('keep: a live legacy daemon is left alone', async () => {
    const w = world('keep', LEGACY, exitsOnTerm);
    assert.equal(await ensureDaemon(options(w, { deps: { ...w.deps, spawn: () => { throw new Error('keep must not spawn'); } } })), 'running');
    assert.deepEqual(w.out, [`tab-recap: ${en.cli.daemonRunning(pidOf(OLD))}`]);
    assert.deepEqual(w.kills, []);
    assert.equal(w.table.alive(pidOf(OLD)), 'live');
});

test('a daemon that ignores SIGTERM is never killed', async () => {
    const w = world('ignores', LEGACY, survives);
    const ensured = await ensureDaemon(options(w, { mode: 'replace', deps: { ...w.deps, spawn: () => { throw new Error('a closing daemon must not get a second writer'); } } }));
    assert.equal(ensured, 'stopping');
    assert.equal(exitCodeOf(ensured), 1);
    assert.deepEqual(w.err, [`tab-recap: 1 — ${en.cli.daemonStillStopping}`]);
    assert.deepEqual(w.kills, [`${OLD} SIGTERM`]);
    assert.equal(w.table.alive(pidOf(OLD)), 'live');
    assert.equal(readFileSync(join(w.root, 'daemon.stopping'), 'utf8').trim(), String(OLD));
});

test('a wedged daemon is killed', async () => {
    const w = world('wedged', LEGACY, exitsOnKill);
    wedge(w.root);
    assert.equal(await ensureDaemon(options(w)), 'started');
    assert.deepEqual(w.kills, [`${OLD} SIGKILL`]);
    assert.deepEqual(w.out, [`tab-recap: ${en.cli.daemonWedged(pidOf(OLD))}`, startedLine(w)]);
});

test('a daemon is SIGKILLed only once its beat is more than 180 s old', async () => {
    const w = world('beat-age', LEGACY, survives);
    const beat = new Date(Date.now() - 1_000);
    writeFileSync(join(w.root, 'daemon.beat'), `${beat.getTime()}\n`);
    utimesSync(join(w.root, 'daemon.beat'), beat, beat);
    const beatAt = statSync(join(w.root, 'daemon.beat')).mtimeMs;
    for (const age of [0, 1_000, 60_000, 179_000, 180_000]) {
        w.clock.now = beatAt + age;
        assert.equal(await ensureDaemon(options(w)), 'running', `beat ${age} ms old`);
        assert.deepEqual(w.kills, []);
    }
    w.clock.now = beatAt + 180_001;
    assert.equal(await ensureDaemon(options(w)), 'started');
    assert.deepEqual(w.kills, [`${OLD} SIGKILL`]);
});

test('the desktop launcher counts as a daemon', async () => {
    const w = world('desktop-launcher', DESKTOP_LAUNCHER, exitsOnTerm);
    assert.equal(daemonLiveness(w.table, pidOf(OLD)), 'live');
    assert.equal(isDaemonCommand(DESKTOP_LAUNCHER), true);
    assert.equal(await ensureDaemon(options(w, { mode: 'replace' })), 'started');
    assert.deepEqual(w.kills, [`${OLD} SIGTERM`]);
});

test('the desktop starter kills a wedged daemon without a message', async () => {
    const w = world('desktop-start', DESKTOP_LAUNCHER, exitsOnKill);
    wedge(w.root);
    assert.equal(await ensureDaemon(options(w, { wedged: 'quiet', running: 'say', makeRoot: true })), 'started');
    assert.deepEqual(w.kills, [`${OLD} SIGKILL`]);
    assert.deepEqual(w.out, [startedLine(w)]);
});

test('the desktop ensure never kills on a stale beat', async () => {
    const w = world('desktop-ensure', DESKTOP_LAUNCHER, exitsOnKill);
    wedge(w.root);
    assert.equal(await ensureDaemon(options(w, { wedged: 'spare', running: 'quiet' })), 'running');
    assert.deepEqual(w.kills, []);
    assert.deepEqual(w.out, []);
    assert.equal(w.table.alive(pidOf(OLD)), 'live');
});

test('the desktop start creates its state dir', async () => {
    const w = world('desktop-new', null, survives);
    const root = join(w.root, 'new', 'desktop');
    assert.equal(existsSync(root), false);
    assert.equal(await ensureDaemon(options(w, { root, wedged: 'quiet', makeRoot: true })), 'started');
    assert.equal(existsSync(root), true);
    assert.equal(w.out.filter((line) => line.includes('daemon started')).length, 1);
});

test('the daemon beat: beating makes it fresh; no beat for too long while the daemon lives makes it wedged; no beat file at all is not', () => {
    const w = world('beat', LEGACY, survives);
    const pidfile = new Pidfile(fsPathOf(w.root), { table: w.table });
    pidfile.claim(pidOf(OLD));
    assert.equal(pidfile.wedged(duration(1000)), 'beating', 'an older daemon that never beat is not called stuck');
    pidfile.beat();
    assert.equal(pidfile.wedged(duration(60_000)), 'beating');
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(join(w.root, 'daemon.beat'), old, old);
    assert.equal(pidfile.wedged(duration(180_000)), 'wedged', 'ten minutes without a beat');
    pidfile.beat();
    assert.equal(pidfile.wedged(duration(180_000)), 'beating', 'beating again clears it');
    utimesSync(join(w.root, 'daemon.beat'), old, old);
    w.table.exit(pidOf(OLD));
    assert.equal(pidfile.wedged(duration(180_000)), 'beating', 'a daemon that is not running is not wedged, just gone');
});

test('status names the code version and the running daemon\'s pid and version, in en and es', () => {
    const w = world('status', LEGACY, survives);
    const pidfile = new Pidfile(fsPathOf(w.root), { table: w.table });
    pidfile.claim(pidOf(OLD), textOf('1.2.3'));
    const code = codeVersion();
    assert.equal(en.cli.statusVersion(code), `version  ${code}`);
    assert.equal(es.cli.statusVersion(code), `versión  ${code}`);
    assert.equal(en.cli.statusDaemon(pidfile.alive(), 'absent', pidfile.daemonVersion()), `daemon   pid ${OLD} v1.2.3`);
    assert.equal(pidfile.daemonVersion(), '1.2.3');
});

const DECOY = '/usr/bin/bun -e setInterval(()=>{},1000)';

const reusedWorld = (name: string): World => {
    const w = world(name, DECOY, exitsOnKill);
    assert.equal(w.table.alive(pidOf(OLD)), 'live');
    assert.equal(daemonLiveness(w.table, pidOf(OLD)), 'dead');
    return w;
};

test('desktop ensure: a reused pid in daemon.pid is not a daemon, so a daemon is started', async () => {
    const w = reusedWorld('reused-ensure');
    assert.equal(await ensureDaemon(options(w, { wedged: 'spare', running: 'quiet', makeRoot: true })), 'started');
    assert.deepEqual(w.kills, []);
    assert.deepEqual(w.out, [startedLine(w)]);
    assert.equal(w.table.alive(pidOf(OLD)), 'live');
});

test('a reused pid in daemon.pid is not alive for the shared or the desktop root, so stop reports idle and status says not running', () => {
    const w = reusedWorld('reused-pidfile');
    for (const root of [w.root, join(w.root, 'desktop')]) {
        mkdirSync(root, { recursive: true });
        writeFileSync(join(root, 'daemon.pid'), `${OLD}\n`);
        const pidfile = new Pidfile(fsPathOf(root), { table: w.table });
        assert.equal(pidfile.alive(), null);
        assert.match(en.cli.statusDaemon(pidfile.alive(), 'absent', pidfile.daemonVersion()), /^daemon {3}not running$/);
    }
});

test('plugin stop: a reused pid in daemon.pid gets no signal and stop reports idle', async () => {
    const root = mkdtempSync(join(temp, 'reused-stop-'));
    writeFileSync(join(root, 'daemon.pid'), `${OLD}\n`);
    const table = new FakeProcessTable();
    table.put(processRow(pidOf(OLD), '/usr/bin/vim notes.md'));
    const out: string[] = [];
    const kills: string[] = [];
    const config = configOf(readerOf({ TAB_RECAP_STATE: root, TAB_RECAP_LOCALE: 'en' }), fsPathOf(root));
    const io = { out: (line: string): void => { out.push(line); }, err: (line: string): void => { out.push(line); } };
    const code = await runCommand(['stop'], { TAB_RECAP_STATE: root }, io, { ...systemDeps, processes: table, kill: (pid, signal) => { kills.push(`${pid} ${signal}`); } }, config);
    assert.equal(code, 0, out.join('\n'));
    assert.deepEqual(out, [`tab-recap: ${en.cli.offIdle}`]);
    assert.deepEqual(kills, []);
});
