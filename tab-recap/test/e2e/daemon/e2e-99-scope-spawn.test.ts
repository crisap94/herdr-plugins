import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from '@stateforge-labs/workplaces-git/testkit';
import { must } from '@stateforge-labs/session-ledger';
import { DaemonLock } from '#src/adapters/os/daemon-lock.ts';
import { NOT_A_SERVICE, SERVICE_DID_NOT_START, scopedLine, type ScopeProbe } from '#src/adapters/os/scope-spawn.ts';
import { en } from '#src/i18n/en.ts';
import { installOf } from '#src/host/install.mjs';
import { parsePid } from '#src/recap/domain/pid.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { ensureDaemon, type EnsureDeps } from '../../../bin/ensure-daemon.ts';
import { lineOf } from '#test/support/launch-line.ts';

const fixture = scratch('e2e-99-');

after(() => {
    fixture.clean();
});

const SYSTEMD_RUN_PID = 4242;
const DAEMON_PID = 7777;
const DAEMON_COMMAND = 'bun /plugin/src/daemon/launch.mjs';

type SpawnOptions = Parameters<EnsureDeps['spawn']>[2];

interface Started {
    readonly command: string;
    readonly args: readonly string[];
    readonly options: SpawnOptions;
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly said: readonly string[];
    readonly log: string;
    readonly root: string;
    readonly later: readonly string[];
}

type Daemon = 'takes-the-lock' | 'never-starts';

interface World {
    readonly probe: ScopeProbe;
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly daemon: Daemon;
}

const readText = (path: string): string => { try { return readFileSync(path, 'utf8'); } catch { return ''; } };

async function started(name: string, world: World, spawns = 1): Promise<Started> {
    const root = join(fixture.root, name, 'state');
    const launcher = join(fixture.root, name, 'never-spawned');
    const spawned: { command: string; args: readonly string[]; options: SpawnOptions }[] = [];
    const said: string[] = [];
    let clock = 1_000_000;
    const ensured = await ensureDaemon({
        root, line: lineOf(process.execPath, [launcher]), mode: 'replace', host: 'terminal', env: { HOME: join(fixture.root, name, 'home'), ...world.env }, markerRoots: [], wedged: 'quiet', makeRoot: true, markers: 'check', messages: en.cli,
        deps: {
            scope: (request) => scopedLine(request, world.probe),
            alive: (pid) => pid === DAEMON_PID,
            cmdline: () => DAEMON_COMMAND,
            now: () => clock,
            sleep: (ms) => { clock += ms; return Promise.resolve(); },
            spawn: (command, args, options) => {
                spawned.push({ command, args, options });
                const service = command === 'systemd-run';
                if (service && world.daemon === 'takes-the-lock') {
                    new DaemonLock(fsPathOf(root), { alive: (): 'live' => 'live' }).acquire(must(parsePid(DAEMON_PID)), null);
                }
                return { pid: service ? SYSTEMD_RUN_PID : DAEMON_PID, unref: (): void => undefined };
            },
            log: (line) => { said.push(line); },
        },
    });
    assert.equal(ensured, 'started');
    assert.equal(spawned.length, spawns);
    const [first, ...rest] = spawned;
    assert.ok(first !== undefined);
    return { command: first.command, args: [...first.args], options: first.options, env: first.options.env ?? {}, said, log: readText(join(root, 'daemon.log')), root, later: rest.map((each) => each.command) };
}

const present: ScopeProbe = () => 'present';
const failing: ScopeProbe = () => 'absent';
const never: ScopeProbe = () => { throw new Error('systemd-run must not be probed'); };

const startedLine = (run: Started): string => run.said.find((line) => line.includes('daemon started')) ?? '';

test('with systemd-run available, the starter runs the daemon as a transient user service that carries the environment and restarts after a failure', { timeout: 30_000 }, async () => {
    const run = await started('service', { probe: present, daemon: 'takes-the-lock', env: { PATH: '/fake/bin', HC_SOCKET: '/run/hc.sock', TAB_RECAP_SCOPE: '', 'BAD-NAME': 'x', UNSET: undefined, MULTILINE: 'a\nb' } });
    assert.equal(run.command, 'systemd-run');
    assert.ok(!run.args.includes('--scope'), run.args.join(' '));
    const separator = run.args.indexOf('--');
    const flags = run.args.slice(0, separator);
    assert.deepEqual(flags.slice(0, 3), ['--user', '--quiet', '--collect']);
    assert.match(flags[3] ?? '', /^--unit=tab-recap-[0-9a-f]{8}-\d+$/);
    assert.ok(flags.includes(`--working-directory=${installOf().root}`), flags.join(' '));
    assert.ok(flags.includes(`--property=StandardOutput=append:${join(run.root, 'daemon.log')}`));
    assert.ok(flags.includes(`--property=StandardError=append:${join(run.root, 'daemon.log')}`));
    assert.ok(flags.includes('--property=KillMode=process'));
    assert.ok(flags.includes('--property=Restart=on-failure'), flags.join(' '));
    assert.ok(flags.includes('--property=RestartSec=5'), flags.join(' '));
    assert.ok(flags.includes('--property=StartLimitIntervalSec=120'), flags.join(' '));
    assert.ok(flags.includes('--property=StartLimitBurst=5'), flags.join(' '));
    const names = flags.filter((flag) => flag.startsWith('--setenv=')).map((flag) => flag.slice('--setenv='.length)).toSorted();
    assert.deepEqual(names, ['HC_SOCKET', 'HOME', 'PATH', 'TAB_RECAP_SCOPE', 'TAB_RECAP_STATE']);
    assert.equal(run.args[separator + 1], process.execPath);
    assert.match(run.args[separator + 2] ?? '', /[\\/]never-spawned$/);
    assert.equal(run.env['TAB_RECAP_STATE'], run.root);
    assert.equal(run.env['HC_SOCKET'], '/run/hc.sock');
    assert.equal(run.options.detached, true);
    assert.deepEqual(run.options.stdio?.slice(0, 1), ['ignore']);
    assert.doesNotMatch(run.log, new RegExp(NOT_A_SERVICE));
});

test("with a transient service, the pid the starter records is the daemon's, not systemd-run's", { timeout: 30_000 }, async () => {
    const run = await started('pid', { probe: present, daemon: 'takes-the-lock', env: { TAB_RECAP_SCOPE: '' } });
    assert.match(startedLine(run), new RegExp(`\\(pid ${DAEMON_PID}\\)`));
    assert.doesNotMatch(startedLine(run), new RegExp(String(SYSTEMD_RUN_PID)));
});

test('with a transient service whose daemon never takes the lock, the starter starts the daemon directly, says so once, and records its pid', { timeout: 30_000 }, async () => {
    const run = await started('silent', { probe: present, daemon: 'never-starts', env: { TAB_RECAP_SCOPE: '' } }, 2);
    assert.equal(run.command, 'systemd-run');
    assert.deepEqual(run.later, [process.execPath]);
    assert.equal(run.log.split(SERVICE_DID_NOT_START).length - 1, 1, run.log);
    assert.doesNotMatch(run.log, new RegExp(NOT_A_SERVICE));
    assert.match(startedLine(run), new RegExp(`\\(pid ${DAEMON_PID}\\)`));
});

test('with a transient service whose daemon takes the lock, the starter starts nothing more', { timeout: 30_000 }, async () => {
    const run = await started('one', { probe: present, daemon: 'takes-the-lock', env: { TAB_RECAP_SCOPE: '' } });
    assert.deepEqual(run.later, []);
    assert.doesNotMatch(run.log, new RegExp(SERVICE_DID_NOT_START));
});

test('when systemd-run fails, the starter starts the daemon directly, says so once, and records its pid', { timeout: 30_000 }, async () => {
    const run = await started('plain', { probe: failing, daemon: 'never-starts', env: { PATH: '/fake/bin', TAB_RECAP_SCOPE: '' } });
    assert.equal(run.command, process.execPath);
    assert.deepEqual(run.args.map((arg) => arg.endsWith('never-spawned')), [true]);
    assert.equal(run.log.split(NOT_A_SERVICE).length - 1, 1, run.log);
    assert.equal(run.env['TAB_RECAP_STATE'], run.root);
    assert.match(startedLine(run), new RegExp(`\\(pid ${DAEMON_PID}\\)`));
});

test('TAB_RECAP_SCOPE=off never runs systemd-run', { timeout: 30_000 }, async () => {
    const run = await started('off', { probe: never, daemon: 'never-starts', env: { PATH: '/fake/bin', TAB_RECAP_SCOPE: 'off' } });
    assert.equal(run.command, process.execPath);
    assert.ok(!run.args.some((arg) => arg.startsWith('--user')), run.args.join(' '));
    assert.equal(existsSync(join(run.root, 'daemon.log')) && run.log.includes(NOT_A_SERVICE), false);
});
