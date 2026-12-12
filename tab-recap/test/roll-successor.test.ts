import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, test } from 'node:test';
import { must, parseDirectory } from '@stateforge-labs/session-ledger';
import { ENSURE_EITHER_FLAG, eitherHostPlans, ensureEither, MERGE_BLOCKED } from '../bin/ensure-daemon.ts';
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
        assert.equal(EITHER_HOST_FLAG, ENSURE_EITHER_FLAG);
        assert.deepEqual(successorLine(launcher).args.slice(-1), ['ensure']);
        writeFileSync(join(plugin, 'bin', 'ensure-daemon.ts'), '');
        assert.deepEqual(successorLine(launcher).args, [join(plugin, 'bin', 'ensure-daemon.ts'), ENSURE_EITHER_FLAG]);
    });

    test('the plans: terminal on, desktop on, both on, both off, and a blocked merge', () => {
        const terminalOnly = rootWith('desktop/disabled');
        assert.deepEqual(plansOf(terminalOnly), [[terminalOnly, 'terminal', 'replace']]);
        const desktopOnly = rootWith('disabled');
        assert.deepEqual(plansOf(desktopOnly), [[desktopOnly, 'desktop', 'replace']]);
        const both = rootWith();
        assert.deepEqual(plansOf(both), [[both, 'terminal', 'replace']]);
        assert.deepEqual(plansOf(rootWith('disabled', 'desktop/disabled')), []);
        const blockedDesktop = rootWith('disabled', MERGE_BLOCKED);
        assert.deepEqual(plansOf(blockedDesktop), [[join(blockedDesktop, 'desktop'), undefined, 'keep']]);
        const blockedBoth = rootWith(MERGE_BLOCKED);
        assert.deepEqual(plansOf(blockedBoth), [[blockedBoth, 'terminal', 'replace'], [join(blockedBoth, 'desktop'), undefined, 'keep']]);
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
