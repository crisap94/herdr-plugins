import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { DESK_PANE, HELD_MS, hostStopWorld, nap, statusOf, type HostStopWorld } from '../support/host-stop-world.ts';

describe('a desktop host stopped while it carries out a board change', () => {
    let world: HostStopWorld;

    beforeEach(async () => {
        world = await hostStopWorld();
    });

    afterEach(async () => {
        await world.close();
    });

    const queueMore = (): void => {
        world.core.event('status', DESK_PANE, statusOf('working'));
        world.core.event('status', DESK_PANE, statusOf('idle'));
        world.queueClosure();
    };

    test('release returns only after the board change in hand has ended, so no beat follows it', { timeout: 30_000 }, async () => {
        await world.holdTurn();
        setTimeout(() => { world.gate.held = false; world.gate.open(); }, HELD_MS);
        await world.hosts.release();
        const released = Date.now();
        await nap(HELD_MS * 2);
        assert.deepEqual(world.beats.filter((at) => at > released), [], 'no beat after release returned');
        assert.equal(world.router.current.lanes.size, 0);
    });

    test('a halted host still carries out the board changes queued behind the one in hand, and opens no new subscription', { timeout: 30_000 }, async () => {
        await world.holdTurn();
        queueMore();
        await nap(HELD_MS);
        setTimeout(() => { world.gate.held = false; world.gate.open(); }, HELD_MS);
        await world.hosts.halt();
        assert.ok(world.seen.some((each) => each.kind === 'lane-closed'), `the queued closure was carried out: ${JSON.stringify(world.seen)}`);
        await nap(HELD_MS);
        assert.equal(world.core.subscribed, 0, 'no subscription outlives the halt');
    });

    test('a released host carries out none of the board changes still queued behind the one in hand', { timeout: 30_000 }, async () => {
        const inHand = await world.holdTurn();
        queueMore();
        await nap(HELD_MS);
        setTimeout(() => { world.gate.held = false; world.gate.open(); }, HELD_MS);
        await world.hosts.release();
        await nap(HELD_MS);
        assert.equal(world.gate.calls, inHand, 'no queued board change reached the dispatcher after the release');
        assert.ok(!world.seen.some((each) => each.kind === 'lane-closed'));
    });

    test('a host switched off outside shutdown records the lanes closed before the switch', { timeout: 30_000 }, async () => {
        await world.holdTurn();
        world.queueClosure();
        world.hosts.follow([]);
        setTimeout(() => { world.gate.held = false; world.gate.open(); }, HELD_MS);
        await world.hosts.stopped();
        assert.ok(world.seen.some((each) => each.kind === 'lane-closed'), `the old host's closure was carried out: ${JSON.stringify(world.seen)}`);
    });
});
