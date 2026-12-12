import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, test } from 'node:test';
import { must, parseDirectory } from '@stateforge-labs/session-ledger';
import { daemonLineOf, EITHER_HOST_WORD, eitherHostPlans, ensureEither, MERGE_BLOCKED } from '../bin/ensure-daemon.ts';
import { readHostSockets, writeHostSocket } from '#src/adapters/os/hosts-file.ts';
import { markStopping, stopAskOf } from '#src/adapters/os/stop-request.ts';
import { EITHER_HOST_FLAG, successorLine, systemProcesses, useOsCalls } from '#src/daemon/shutdown.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { parsePid } from '#src/recap/domain/pid.ts';
import { daemonWorld } from './e2e/support/daemon-world.ts';

const rootWith = (...files: readonly string[]): string => {
    const root = mkdtempSync(join(tmpdir(), 'roll-successor-'));
    mkdirSync(join(root, 'desktop'), { recursive: true });
    for (const file of files) { writeFileSync(join(root, file), '1\n'); }
    return root;
};

const plansOf = (root: string): readonly (readonly [string, string | undefined, string])[] => eitherHostPlans(root, {}).map((plan) => [plan.root, plan.host, plan.mode]);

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
        assert.deepEqual(plansOf(join(blockedDesktop, 'desktop')), [[join(blockedDesktop, 'desktop'), undefined, 'keep']]);
        const blockedBoth = rootWith(MERGE_BLOCKED);
        assert.deepEqual(plansOf(blockedBoth), [[blockedBoth, undefined, 'replace']]);
        assert.deepEqual(plansOf(join(blockedBoth, 'desktop')), [[join(blockedBoth, 'desktop'), undefined, 'keep']]);
        const ownOff = rootWith(MERGE_BLOCKED, 'desktop/disabled');
        assert.deepEqual(plansOf(join(ownOff, 'desktop')), []);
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

    test('a restart with only the desktop host on leaves a daemon, where the old ensure leaves none', { timeout: 60_000 }, async () => {
        const world = await daemonWorld({ env: { TAB_RECAP_HOSTS: 'desktop' } });
        try {
            writeFileSync(join(world.stateDir, 'disabled'), '1\n');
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
