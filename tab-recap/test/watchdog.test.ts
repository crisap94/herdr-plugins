import { test } from 'node:test';
import { uncheckedMilliseconds } from '#src/recap/domain/ids.ts';
import assert from 'node:assert/strict';
import { boundedBy } from '#src/daemon/bounded.ts';
import { AsyncQueue } from '#src/recap/application/async-queue.ts';
import { Informer } from '#src/recap/application/informer.ts';
import type { Blindness } from '#src/recap/application/informer.ts';
import { DEFAULT_POLICY } from '#src/recap/domain/policy.ts';
import { duration, instant } from '@stateforge-labs/session-ledger';
import { sessionOfForKind } from '#src/adapters/herdr/session-registry.ts';
import type { FleetFrame, FleetFeed, FleetSnapshotResult, FleetStreamResult } from '#src/ports/fleet-source.ts';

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
