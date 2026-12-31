import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { afterEach, describe, test } from 'node:test';
import { createFakeHerdr } from '@stateforge-labs/herdr-sdk/test-kit';
import { FakeHcCore } from '@stateforge-labs/herdr-sdk/core/test-kit';
import { openStoreAt } from '#src/adapters/db/database.ts';
import { SystemClock } from '#src/adapters/os/system-clock.ts';
import { parseSocketPath } from '#src/adapters/herdr-core/sdk-core.ts';
import { stageHosts } from '#src/daemon/hosts.ts';
import { Informer, type InformerHooks } from '#src/recap/application/informer.ts';
import { DEFAULT_POLICY } from '#src/recap/domain/policy.ts';
import type { Fleet } from '#src/ports/fleet.ts';
import type { FsPath } from '#src/recap/domain/fs-path.ts';
import { instant, must, parseDirectory } from '@stateforge-labs/session-ledger';
import { daemonLineOf, EITHER_HOST_WORD, eitherHostPlans, ensureEither, MERGE_BLOCKED } from '../bin/ensure-daemon.ts';
import { readHostSockets, writeHostSocket, writeLiveHosts } from '#src/adapters/os/hosts-file.ts';
import { markStopping, stopAskOf } from '#src/adapters/os/stop-request.ts';
import { EITHER_HOST_FLAG, successorLine, systemProcesses, useOsCalls, type OsCalls } from '#src/daemon/shutdown.ts';
import { slot as rollSlot } from '#src/daemon/slots/roll.ts';
import { daemonCommands } from '#src/daemon/commands/index.ts';
import { parseVersion, type SlotContext } from '#src/daemon/slots.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { parsePid } from '#src/recap/domain/pid.ts';
import { daemonWorld } from './e2e/support/daemon-world.ts';
import { overlay } from '#test/support/env-overlay.ts';

const rootWith = (...files: readonly string[]): string => {
    const root = mkdtempSync(join(tmpdir(), 'roll-successor-'));
    mkdirSync(join(root, 'desktop'), { recursive: true });
    for (const file of files) { writeFileSync(join(root, file), '1\n'); }
    return root;
};

const OWN = { TAB_RECAP_HOSTS: 'desktop' };

const settleRoll = async (): Promise<void> => {
    for (let i = 0; i < 5; i += 1) { await new Promise((r) => { setImmediate(r); }); }
};

const plansOf = (root: string, env: Readonly<Record<string, string>> = {}): readonly (readonly [string, string | undefined, string])[] => eitherHostPlans(root, env).map((plan) => [plan.root, plan.host, plan.mode]);

describe('the successor starts a daemon when either host is on', () => {
    afterEach((): void => { useOsCalls(null); });

    test('the waiter runs the either-host ensure from the successor install, and the old ensure when that file is missing', () => {
        const plugin = mkdtempSync(join(tmpdir(), 'roll-plugin-'));
        mkdirSync(join(plugin, 'bin'), { recursive: true });
        const launcher = fsPathOf(`${plugin}/bin/tab-recap.mjs`);
        assert.deepEqual(successorLine(launcher).args.slice(-1), ['ensure']);
        writeFileSync(join(plugin, 'bin', 'ensure-daemon.ts'), 'export const ensureDaemon = 1;\n');
        assert.deepEqual(successorLine(launcher).args.slice(-1), ['ensure']);
        writeFileSync(join(plugin, 'bin', 'ensure-daemon.ts'), `if (import.meta.main && process.argv.includes('${EITHER_HOST_FLAG}')) {}\n`);
        assert.deepEqual(successorLine(launcher).args, [join(plugin, 'bin', 'ensure-daemon.ts'), EITHER_HOST_FLAG]);
    });

    test('the daemon starts from the fresh binary when there is one, and from source when there is none or it is stale', () => {
        const plugin = mkdtempSync(join(tmpdir(), 'roll-binary-'));
        mkdirSync(join(plugin, 'dist'), { recursive: true });
        writeFileSync(join(plugin, 'herdr-plugin.toml'), 'version = "1.2.3"\n');
        assert.notEqual(daemonLineOf({}, plugin).args[0], 'launch');
        writeFileSync(join(plugin, 'dist', 'tab-recap'), '');
        chmodSync(join(plugin, 'dist', 'tab-recap'), 0o755);
        writeFileSync(join(plugin, 'dist', 'tab-recap.stamp'), 'version=1.2.3\n');
        const later = new Date(Date.now() + 60_000);
        utimesSync(join(plugin, 'dist', 'tab-recap'), later, later);
        const fresh = daemonLineOf({}, plugin);
        assert.deepEqual([fresh.command, fresh.args], [join(plugin, 'dist', 'tab-recap'), ['launch', 'daemon', join(plugin, 'src', 'daemon', 'launch.mjs')]]);
        assert.notEqual(daemonLineOf({ TAB_RECAP_FROM_SOURCE: '1' }, plugin).command, join(plugin, 'dist', 'tab-recap'));
        utimesSync(join(plugin, 'herdr-plugin.toml'), new Date(Date.now() + 120_000), new Date(Date.now() + 120_000));
        assert.notEqual(daemonLineOf({}, plugin).command, join(plugin, 'dist', 'tab-recap'));
    });

    test('the plans name no starter host, so the waiter environment never overwrites a recorded socket', () => {
        const root = rootWith();
        assert.deepEqual(eitherHostPlans(root, { HERDR_SOCKET_PATH: '/run/old.sock' }).map((plan) => plan.host), [undefined]);
    });

    test('the plans: terminal on, desktop on, both on, both off, and a blocked merge', () => {
        const terminalOnly = rootWith('desktop/disabled');
        assert.deepEqual(plansOf(terminalOnly), [[terminalOnly, undefined, 'replace']]);
        const desktopOnly = rootWith('disabled');
        assert.deepEqual(plansOf(desktopOnly), [[desktopOnly, undefined, 'replace']]);
        const both = rootWith();
        assert.deepEqual(plansOf(both), [[both, undefined, 'replace']]);
        assert.deepEqual(plansOf(rootWith('disabled', 'desktop/disabled')), []);
        const blockedDesktop = rootWith('disabled', MERGE_BLOCKED);
        assert.deepEqual(plansOf(blockedDesktop), []);
        assert.deepEqual(plansOf(join(blockedDesktop, 'desktop'), OWN), [[join(blockedDesktop, 'desktop'), undefined, 'keep']]);
        const blockedBoth = rootWith(MERGE_BLOCKED);
        assert.deepEqual(plansOf(blockedBoth), [[blockedBoth, undefined, 'replace']]);
        const neverUsed = rootWith('disabled');
        rmSync(join(neverUsed, 'desktop'), { recursive: true });
        assert.deepEqual(plansOf(neverUsed), []);
        writeLiveHosts(must(parseDirectory(neverUsed)), { desktop: { socket: null, state: 'connected', at: instant(1) } }, must(parsePid(4_194_556)));
        assert.deepEqual(plansOf(neverUsed), [[neverUsed, undefined, 'replace']]);
        assert.deepEqual(plansOf(join(blockedBoth, 'desktop'), OWN), [[join(blockedBoth, 'desktop'), undefined, 'keep']]);
        const ownOff = rootWith(MERGE_BLOCKED, 'desktop/disabled');
        assert.deepEqual(plansOf(join(ownOff, 'desktop'), OWN), []);
        assert.deepEqual(plansOf(join(blockedBoth, 'desktop')), [[join(blockedBoth, 'desktop'), undefined, 'replace']]);
        assert.deepEqual(plansOf(join(blockedBoth, 'desktop'), { TAB_RECAP_GUI_DIR: join(blockedBoth, 'desktop') }), [[join(blockedBoth, 'desktop'), undefined, 'keep']]);
    });

    test('the flag the daemon line names is the flag the script answers to, and the real successor line carries both', () => {
        assert.equal(EITHER_HOST_WORD, EITHER_HOST_FLAG);
        const checkout = join(import.meta.dirname, '..');
        const line = successorLine(fsPathOf(`${checkout}/bin/tab-recap.mjs`));
        assert.deepEqual(line.args, [join(checkout, 'bin', 'ensure-daemon.ts'), '--either-host']);
    });

    test('terminateSelf marks the stop with the daemon pid before it signals that pid', () => {
        const root = must(parseDirectory(mkdtempSync(join(tmpdir(), 'roll-self-'))));
        const self = must(parsePid(4_194_555));
        const seen: string[] = [];
        useOsCalls({ spawn: () => undefined, terminate: (pid) => { seen.push(`${pid} ${stopAskOf(root, pid)}`); } });
        systemProcesses(root, self).terminateSelf();
        assert.deepEqual(seen, ['4194555 asked']);
    });

    test('every daemon restart path (self-roll and API restart) spawns its waiter with an absolute launcher and a cwd outside the old checkout', async () => {
        const sandbox = realpathSync(mkdtempSync(join(tmpdir(), 'roll-cwd-')));
        const oldCheckout = join(sandbox, 'old-checkout');
        const nextCheckout = join(sandbox, 'new-checkout');
        mkdirSync(oldCheckout, { recursive: true });
        mkdirSync(join(nextCheckout, 'bin'), { recursive: true });
        const nextLauncherAbs = `${nextCheckout}/bin/tab-recap.mjs`;
        writeFileSync(join(nextCheckout, 'bin', 'ensure-daemon.ts'), `if (import.meta.main && process.argv.includes('${EITHER_HOST_FLAG}')) {}\n`);
        const root = must(parseDirectory(join(sandbox, 'state')));
        mkdirSync(root, { recursive: true });
        const previousCwd = process.cwd();
        const restoreEnv = overlay({ HOME: sandbox, XDG_CONFIG_HOME: join(sandbox, 'xdg'), HERDR_CONFIG_PATH: join(sandbox, 'herdr.toml'), HERDR_SOCKET_PATH: join(sandbox, 'none.sock'), HERDR_SOCKET: join(sandbox, 'none.sock') });
        process.chdir(oldCheckout);
        try {
            const relLauncher = fsPathOf(relative(oldCheckout, nextLauncherAbs));
            assert.equal(isAbsolute(relLauncher), false);
            const seen: { path: string; expectedRoot: string; line: { command: string; args: readonly string[] }; options: Parameters<OsCalls['spawn']>[1] }[] = [];
            let current = '';
            let expectedRoot = '';
            useOsCalls({
                spawn: (line, options): void => { seen.push({ path: current, expectedRoot, line, options }); },
                terminate: (): void => undefined,
            });
            current = 'self-roll';
            expectedRoot = resolve(nextCheckout);
            const context = {
                root,
                version: parseVersion('1.0.0'),
                store: { compactions: { autoInProgress: () => 'idle' } },
                installs: {
                    active: () => Promise.resolve({
                        kind: 'install',
                        version: parseVersion('99.0.0'),
                        launcher: relLauncher,
                    }),
                },
                log: () => undefined,
            } as unknown as SlotContext;
            const roll = await rollSlot.start(context);
            try {
                roll.tick?.();
                await settleRoll();
                roll.tick?.();
                await settleRoll();
            } finally {
                await roll.stop();
            }

            current = 'api-restart';
            expectedRoot = join(import.meta.dirname, '..');
            const cmds = daemonCommands({
                wired: () => ({
                    storeHost: 'terminal',
                    wanted: () => [],
                    hosts: { names: () => ['terminal'], states: () => new Map() },
                } as never),
                daemon: {
                    deps: {
                        self: must(parsePid(4_194_555)),
                        startedAt: instant(1),
                        sockets: () => ({ terminal: null, desktop: null }),
                        timers: { sleep: () => Promise.resolve(), after: () => (): void => undefined },
                        config: { stateDirectory: () => root, settingReader: () => (): undefined => undefined },
                    },
                    log: () => undefined,
                } as never,
                bus: { publish: () => undefined } as never,
                newId: () => '' as never,
                now: () => instant(1),
                log: () => undefined,
            });
            const restarted = await cmds.restart();
            assert.equal(restarted.kind, 'ok');

            assert.deepEqual(seen.map((entry) => entry.path), ['self-roll', 'api-restart']);
            for (const entry of seen) {
                assert.equal(entry.options.detached, true);
                assert.equal(entry.options.stdio, 'ignore');
                assert.equal(entry.options.cwd, entry.expectedRoot);
                assert.notEqual(entry.options.cwd, oldCheckout);
                const launched = entry.line.args[entry.line.args.length - 2] ?? '';
                assert.equal(isAbsolute(launched), true);
                assert.equal(launched, join(entry.expectedRoot, 'bin', 'ensure-daemon.ts'));
                assert.equal(entry.line.args[entry.line.args.length - 1], EITHER_HOST_FLAG);
            }
        } finally {
            restoreEnv();
            process.chdir(previousCwd);
            rmSync(sandbox, { recursive: true, force: true });
        }
    });

    test('a restart with only the desktop host on leaves a daemon, where the old ensure leaves none', { timeout: 60_000 }, async () => {
        const world = await daemonWorld({ env: { TAB_RECAP_HOSTS: 'desktop' } });
        try {
            writeFileSync(join(world.stateDir, 'disabled'), '1\n');
            mkdirSync(join(world.stateDir, 'desktop'), { recursive: true });
            assert.equal((await world.command('ensure')).code, 0);
            assert.deepEqual(world.daemonsIn(world.stateDir), []);
            assert.equal(await ensureEither(world.stateDir, world.env, world.ensureDeps()), 'started');
            assert.equal(world.daemonsIn(world.stateDir).length, 1);
            await world.awaitLog(/daemon \d+ up, state in \S+/);
            assert.equal(world.daemonsIn(world.stateDir).length, 1);
        } finally {
            await world.close();
        }
    });

    test('a socket recorded for the desktop host survives the either-host ensure', { timeout: 60_000 }, async () => {
        const world = await daemonWorld({ env: { TAB_RECAP_HOSTS: 'desktop', HC_SOCKET: '/run/old-hc.sock' } });
        try {
            const root = must(parseDirectory(world.stateDir));
            writeFileSync(join(world.stateDir, 'disabled'), '1\n');
            mkdirSync(join(world.stateDir, 'desktop'), { recursive: true });
            writeHostSocket(root, 'desktop', fsPathOf('/run/new-hc.sock'));
            assert.equal(await ensureEither(world.stateDir, { ...world.env, HC_SOCKET: '/run/old-hc.sock' }, world.ensureDeps()), 'started');
            assert.equal(readHostSockets(root).desktop?.socket, '/run/new-hc.sock');
        } finally {
            await world.close();
        }
    });

    test('an ensure during a stop starts no second daemon, and one after the exit starts exactly one', { timeout: 60_000 }, async () => {
        const world = await daemonWorld({ env: { TAB_RECAP_HOSTS: 'desktop' } });
        try {
            writeFileSync(join(world.stateDir, 'disabled'), '1\n');
            mkdirSync(join(world.stateDir, 'desktop'), { recursive: true });
            const first = world.daemon();
            await world.awaitLog(/daemon \d+ up, state in \S+/);
            markStopping(must(parseDirectory(world.stateDir)), must(parsePid(first.pid)));
            assert.equal(await ensureEither(world.stateDir, world.env, world.ensureDeps()), 'stopping');
            assert.deepEqual(world.daemonsIn(world.stateDir), [first.pid]);
            world.signal(first.pid, 'SIGTERM');
            assert.equal(await first.exited, 0);
            assert.equal(await ensureEither(world.stateDir, world.env, world.ensureDeps()), 'started');
            assert.equal(world.daemonsIn(world.stateDir).length, 1);
            assert.notEqual(world.daemonsIn(world.stateDir)[0], first.pid);
        } finally {
            await world.close();
        }
    });
});

const QUIET: InformerHooks = { onIntents: () => Promise.resolve(), onBlind: () => undefined, onUnknownKind: () => undefined, onBeat: () => undefined, sessionIdentity: () => null };

const socketOfFleet = (fleet: Fleet, field: 'wire' | 'path'): unknown => {
    const held: unknown = Reflect.get(fleet, field);
    return field === 'wire' ? Reflect.get(held as object, 'socket') : held;
};

const OLD = '/run/OLD-boot.sock';

interface RetargetRig {
    readonly fleets: Fleet[];
    readonly hosts: ReturnType<ReturnType<typeof stageHosts>['hosts']>;
    readonly close: () => void;
}

const retargetRigOf = (names: readonly ('terminal' | 'desktop')[], first: string): RetargetRig => {
    const dir = mkdtempSync(join(tmpdir(), 'retarget-'));
    mkdirSync(join(dir, 'state'), { recursive: true });
    const opened = openStoreAt(join(dir, 'state', 'tab-recap.db') as FsPath);
    if (opened.kind !== 'ready') { throw new Error('store'); }
    const parsed = parseSocketPath(fsPathOf(first));
    if (parsed.kind !== 'ok') { throw new Error('socket'); }
    const fleets: Fleet[] = [];
    const hosts = stageHosts(opened, { names, storeHost: names[0] ?? 'terminal' }).hosts({
        root: must(parseDirectory(dir)),
        time: { clock: new SystemClock() },
        informerFor: (fleet) => { fleets.push(fleet); return new Informer(fleet, new SystemClock(), DEFAULT_POLICY, QUIET); },
        log: () => undefined,
        flush: () => Promise.resolve(),
        terminal: parsed.value,
        desktop: { path: parsed.value, claudeHome: must(parseDirectory(join(dir, 'home', '.claude'))) },
    });
    return { fleets, hosts, close: (): void => { opened.close(); } };
};

describe('a retarget of a host that has not started', () => {
    test('the terminal host takes its first fleet on the new socket', { timeout: 60_000 }, async () => {
        const socketPath = join(mkdtempSync(join(tmpdir(), 'retarget-herdr-')), 'new.sock');
        const herdr = await createFakeHerdr({ socketPath });
        const rig = retargetRigOf(['terminal'], OLD);
        try {
            const target = parseSocketPath(fsPathOf(socketPath));
            if (target.kind !== 'ok') { throw new Error('socket'); }
            await rig.hosts.retarget('terminal', target.value);
            await rig.hosts.start('terminal');
            assert.deepEqual(rig.fleets.map((fleet) => socketOfFleet(fleet, 'wire')), [socketPath]);
            assert.equal(rig.hosts.socketOf('terminal'), socketPath);
        } finally {
            await rig.hosts.stop();
            rig.close();
            await herdr.stop();
        }
    });

    test('a retarget to the socket a running host already uses leaves its fleet and informer alone', { timeout: 60_000 }, async () => {
        const socketPath = join(mkdtempSync(join(tmpdir(), 'retarget-same-')), 'same.sock');
        const herdr = await createFakeHerdr({ socketPath });
        const core = await FakeHcCore.start();
        const terminal = retargetRigOf(['terminal'], socketPath);
        const desktop = retargetRigOf(['desktop'], core.path);
        try {
            for (const [rig, name, path] of [[terminal, 'terminal', socketPath], [desktop, 'desktop', core.path]] as const) {
                const target = parseSocketPath(fsPathOf(path));
                if (target.kind !== 'ok') { throw new Error('socket'); }
                await rig.hosts.start(name);
                await rig.hosts.retarget(name, target.value);
                assert.equal(rig.fleets.length, 1);
            }
        } finally {
            await terminal.hosts.stop();
            await desktop.hosts.stop();
            terminal.close();
            desktop.close();
            await herdr.stop();
            await core.stop();
        }
    });

    test('the desktop host takes its first fleet on the new socket', { timeout: 60_000 }, async () => {
        const core = await FakeHcCore.start();
        const rig = retargetRigOf(['desktop'], OLD);
        try {
            await rig.hosts.retarget('desktop', core.path);
            await rig.hosts.start('desktop');
            assert.deepEqual(rig.fleets.map((fleet) => socketOfFleet(fleet, 'path')), [core.path]);
        } finally {
            await rig.hosts.stop();
            rig.close();
            await core.stop();
        }
    });
});
