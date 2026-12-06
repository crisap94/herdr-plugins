import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { GitWorkplaces } from '@stateforge-labs/workplaces-git';
import { PathHarnessDirectory } from '#src/adapters/harness/on-path.ts';
import { blockingPause, SYSTEM_PROCESS_TABLE } from '#src/adapters/os/process-table.ts';
import { SYSTEM_CLOCK } from '#src/ports/timers.ts';
import { configOf } from '#src/daemon/config-of.ts';
import { environmentReader } from '#src/daemon/config.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { applyHostSockets, processExit, processSignals, STOP_SIGNALS, systemDeps } from '#src/daemon/system-deps.ts';
import { daemonHarness } from '#test/support/daemon-harness.ts';
import { markStopping } from '../../bin/stop-marker.ts';

const MAIN = join(import.meta.dirname, '..', '..', 'src', 'daemon', 'main.ts');
const ONE_STATEMENT = "import { runDaemon } from './run-daemon.ts';\nimport { systemDeps } from './system-deps.ts';\n\nprocess.exitCode = await runDaemon(systemDeps());\n";

test('the daemon entry is the one statement that runs the daemon with the system deps', () => {
    assert.equal(readFileSync(MAIN, 'utf8'), ONE_STATEMENT);
});

test('systemDeps binds the real process: its pid, process table, lock pause, clock, exit, signals, sockets, PATH harnesses, git and the environment config', () => {
    const deps = systemDeps();
    assert.equal(deps.self, process.pid);
    assert.equal(deps.processes, SYSTEM_PROCESS_TABLE);
    assert.equal(deps.pause, blockingPause);
    assert.equal(deps.clock, SYSTEM_CLOCK);
    assert.equal(deps.desktopTimers, undefined, 'the desktop host keeps its detached bus and read timers');
    assert.equal(deps.exit, processExit);
    assert.equal(deps.signals, processSignals);
    assert.equal(deps.sockets, applyHostSockets);
    assert.equal(deps.home, homedir());
    assert.ok(deps.harnesses instanceof PathHarnessDirectory);
    assert.ok(deps.repos instanceof GitWorkplaces);
    assert.equal(deps.config.stateDirectory(), configOf(environmentReader, fsPathOf(homedir())).stateDirectory());
    assert.ok(deps.startedAt <= Date.now());
});

test('the system signal source adds one SIGTERM and one SIGINT listener on process, calls back through them, and removes them', () => {
    const before = STOP_SIGNALS.map((signal) => process.listeners(signal));
    let stops = 0;
    const unsubscribe = processSignals.onStop(() => { stops += 1; });
    STOP_SIGNALS.forEach((signal, at) => {
        const added = process.listeners(signal).filter((listener) => !(before[at] ?? []).includes(listener));
        assert.equal(added.length, 1);
        added[0]?.(signal);
    });
    unsubscribe();
    assert.equal(stops, 2);
    assert.deepEqual(STOP_SIGNALS.map((signal) => process.listeners(signal)), before);
});

test('a daemon boots in the test process on a fake herdr, holds the lock against a second boot, and stops on its signal without exiting the runner', async () => {
    const harness = await daemonHarness({ env: { TAB_RECAP_HOSTS: 'terminal' } });
    try {
        const started = performance.now();
        const first = await harness.boot();
        await first.awaitLog(new RegExp(`daemon ${first.pid} up, state in `));
        const bootMs = performance.now() - started;
        process.stdout.write(`in-process cold boot: ${bootMs.toFixed(1)} ms\n`);
        assert.equal(readFileSync(join(harness.stateDir, 'daemon.pid'), 'utf8').trim(), String(first.pid));
        const second = await harness.boot();
        await second.awaitLog(new RegExp(`another daemon is running \\(pid ${first.pid}\\)`));
        assert.equal(await second.stopped, 0);
        assert.equal(harness.processes.alive(first.pid), 'live');
        markStopping(first.root, first.pid);
        first.signal('SIGTERM');
        await harness.advance(1_000);
        assert.equal(await first.stopped, 0);
        assert.equal(harness.processes.alive(first.pid), 'dead');
        assert.equal(existsSync(join(harness.stateDir, 'daemon.pid')) ? readFileSync(join(harness.stateDir, 'daemon.pid'), 'utf8').trim() : '', '');
    } finally {
        await harness.close();
    }
});
