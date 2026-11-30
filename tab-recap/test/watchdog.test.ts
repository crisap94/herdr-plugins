import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { parsePid } from '#src/recap/domain/pid.ts';
import { must } from '@stateforge-labs/session-ledger';
import { test } from 'node:test';
import { uncheckedMilliseconds } from '#src/recap/domain/ids.ts';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pidfile } from '#src/adapters/os/pidfile.ts';
import { boundedBy } from '#src/daemon/bounded.ts';
import { AsyncQueue } from '#src/recap/application/async-queue.ts';
import { Informer } from '#src/recap/application/informer.ts';
import type { Blindness } from '#src/recap/application/informer.ts';
import { DEFAULT_POLICY } from '#src/recap/domain/policy.ts';
import { duration, instant } from '@stateforge-labs/session-ledger';
import { sessionOfForKind } from '#src/adapters/herdr/session-registry.ts';
import type { FleetFrame, FleetFeed, FleetSnapshotResult, FleetStreamResult } from '#src/ports/fleet-source.ts';

const FAKE_DAEMON = join(import.meta.dirname, 'fixtures', 'unify', 'daemon', 'launch.mjs');

async function fakeDaemon(root: string): Promise<ChildProcess> {
    const child = spawn(process.execPath, [FAKE_DAEMON], { env: { ...process.env, FAKE_ROOT: root, FAKE_BEAT: 'off' }, stdio: ['ignore', 'pipe', 'inherit'] });
    await new Promise<void>((resolve) => { child.stdout.on('data', (chunk: Buffer) => { if (chunk.toString().includes('ready')) { resolve(); } }); });
    return child;
}

async function reaped(child: ChildProcess): Promise<void> {
    if (child.exitCode === null && child.signalCode === null) {
        const gone = new Promise<void>((resolve) => { child.on('exit', () => { resolve(); }); });
        child.kill('SIGKILL');
        await gone;
    }
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

function silentHerdr(): { source: FleetFeed; subscribes: () => number } {
    let subscribes = 0;
    let answered = false;
    const source: FleetFeed = {
        snapshot: (): Promise<FleetSnapshotResult> => {
            if (answered) {
                return new Promise<FleetSnapshotResult>(() => undefined);
            }
            answered = true;
            return Promise.resolve({ kind: 'snapshot', focusedTab: null, seen: { focusedTab: null, lanes: [], panes: [], columns: [], widths: new Map() }, paneTokens: new Map() });
        },
        subscribe: (): Promise<FleetStreamResult> => {
            subscribes += 1;
            return Promise.resolve({ kind: 'stream', stream: { frames: (): AsyncIterable<FleetFrame> => new AsyncQueue<FleetFrame>(), close: (): void => undefined } });
        },
    };
    return { source, subscribes: (): number => subscribes };
}

test('watchdog: after N minutes with no frame and no snapshot the tick says so and subscribes afresh', async () => {
    let now = 0;
    const blind: Blindness[] = [];
    const { source, subscribes } = silentHerdr();
    const informer = new Informer(source, { now: (): ReturnType<typeof instant> => instant(now) }, DEFAULT_POLICY, {
        onIntents: (): Promise<void> => Promise.resolve(),
        onBlind: (blindness): void => { blind.push(blindness); }, onUnknownKind: (): void => undefined, onBeat: (): void => undefined,
        sessionIdentity: sessionOfForKind,
    }, { retryBaseMs: uncheckedMilliseconds(10), retryMaxMs: uncheckedMilliseconds(40), resyncDebounceMs: uncheckedMilliseconds(5), watchdogMs: uncheckedMilliseconds(5 * 60_000) });
    try {
        await informer.enterSubscription();
        await pause(20);
        const before = subscribes();
        now = 4 * 60_000;
        informer.tick();
        await pause(20);
        assert.equal(subscribes(), before, 'four quiet minutes are not yet worth a new subscription');
        now = 6 * 60_000;
        informer.tick();
        await pause(20);
        assert.ok(subscribes() > before, 'six quiet minutes are');
        assert.match(blind.at(-1)?.saying ?? '', /no frame and no snapshot from herdr for 6 min/);
        const after = subscribes();
        now = 6 * 60_000 + 60_000;
        informer.tick();
        await pause(20);
        assert.equal(subscribes(), after, 'the clock restarts: it does not fire again a minute later');
    } finally {
        informer.stop();
    }
});

test('watchdog: a frame, or a snapshot, counts as a sign of life', async () => {
    let now = 0;
    const queue = new AsyncQueue<FleetFrame>();
    let subscribes = 0;
    const source: FleetFeed = {
        snapshot: (): Promise<FleetSnapshotResult> => Promise.resolve({ kind: 'snapshot', focusedTab: null, seen: { focusedTab: null, lanes: [], panes: [], columns: [], widths: new Map() }, paneTokens: new Map() }),
        subscribe: (): Promise<FleetStreamResult> => { subscribes += 1; return Promise.resolve({ kind: 'stream', stream: { frames: (): AsyncIterable<FleetFrame> => queue, close: (): void => undefined } }); },
    };
    const informer = new Informer(source, { now: (): ReturnType<typeof instant> => instant(now) }, DEFAULT_POLICY, {
        onIntents: (): Promise<void> => Promise.resolve(),
        onBlind: (): void => undefined, onUnknownKind: (): void => undefined, onBeat: (): void => undefined,
        sessionIdentity: sessionOfForKind,
    }, { retryBaseMs: uncheckedMilliseconds(10), retryMaxMs: uncheckedMilliseconds(40), resyncDebounceMs: uncheckedMilliseconds(5), watchdogMs: uncheckedMilliseconds(5 * 60_000) });
    try {
        await informer.enterSubscription();
        void informer.run();
        const before = subscribes;
        for (let minute = 1; minute <= 12; minute += 1) {
            now = minute * 60_000;
            informer.tick();
            await pause(25);
        }
        assert.ok(subscribes - before <= 1, `ticks that take a snapshot keep the watchdog quiet (resubscribed ${subscribes - before}x: only the 10th-tick safety net)`);
    } finally {
        informer.stop();
    }
});

test('bounded: a task that takes too long is given up on, one that fails still fails, and a quick one is done', async () => {
    assert.equal(await boundedBy(Promise.resolve(), duration(1000)), 'done');
    assert.equal(await boundedBy(new Promise<void>(() => undefined), duration(20)), 'timeout');
    await assert.rejects(boundedBy(Promise.reject(new Error('boom')), duration(1000)), /boom/);
});

test('the daemon beat: beating makes it fresh; no beat for too long while the daemon lives makes it wedged; no beat file at all is not', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'recap-beat-'));
    const daemon = await fakeDaemon(dir);
    try {
        const pidfile = new Pidfile(fsPathOf(dir));
        pidfile.claim(must(parsePid(daemon.pid ?? 0)));
        assert.equal(pidfile.wedged(duration(1000)) === 'wedged', false, 'an older daemon that never beat is not called stuck');
        pidfile.beat();
        assert.equal(pidfile.wedged(duration(60_000)) === 'wedged', false);
        const old = new Date(Date.now() - 10 * 60_000);
        utimesSync(join(dir, 'daemon.beat'), old, old);
        assert.equal(pidfile.wedged(duration(180_000)) === 'wedged', true, 'ten minutes without a beat');
        pidfile.beat();
        assert.equal(pidfile.wedged(duration(180_000)) === 'wedged', false, 'beating again clears it');
        utimesSync(join(dir, 'daemon.beat'), old, old);
        rmSync(join(dir, 'daemon.pid'));
        writeFileSync(join(dir, 'daemon.pid'), '999999999\n');
        assert.equal(pidfile.wedged(duration(180_000)) === 'wedged', false, 'a daemon that is not running is not wedged, just gone');
    } finally {
        await reaped(daemon);
        rmSync(dir, { recursive: true });
    }
});
