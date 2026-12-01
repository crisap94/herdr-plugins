import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { killDaemon, stopDaemon } from '#src/daemon/daemon-stop.ts';
import { HELD_MS, hostStopWorld, SHORT, type HostStopWorld } from '../support/host-stop-world.ts';

const opened = (at: HostStopWorld): void => { setTimeout(() => { at.gate.held = false; at.gate.open(); }, HELD_MS); };

describe('a daemon stopping while a host carries out a board change', () => {
    let world: HostStopWorld | null = null;

    afterEach(async () => {
        await world?.close();
        world = null;
    });

    test('a lane closure queued at SIGTERM is recorded before the store closes', { timeout: 30_000 }, async () => {
        const at = await hostStopWorld();
        world = at;
        await at.holdTurn();
        at.queueClosure();
        opened(at);
        await stopDaemon(at.parts(SHORT));
        assert.ok(at.closed());
        assert.deepEqual(at.seen.filter((each) => each.kind === 'lane-closed'), [{ kind: 'lane-closed', open: true }]);
        assert.ok(at.seen.every((each) => each.open), JSON.stringify(at.seen));
    });

    test('a stop during a slow host switch stops every informer before the slots stop and the store closes', { timeout: 30_000 }, async () => {
        const at = await hostStopWorld(['terminal', 'desktop']);
        world = at;
        await at.holdTurn();
        at.hosts.follow(['terminal']);
        const running = { atSlots: -1, atClose: -1 };
        const live = (): number => at.informers.filter((informer) => informer.stopped === 'absent').length;
        const parts = at.parts(SHORT, () => { running.atSlots = live(); return Promise.resolve(); });
        await stopDaemon({ ...parts, store: { close: () => { running.atClose = live(); parts.store.close(); } } });
        assert.deepEqual(running, { atSlots: 0, atClose: 0 });
    });

    test('a killed daemon drops the queued closure, lets the change in hand finish, and only then closes the store', { timeout: 30_000 }, async () => {
        const at = await hostStopWorld();
        world = at;
        const inHand = await at.holdTurn();
        at.queueClosure();
        opened(at);
        await killDaemon(at.parts(SHORT));
        assert.ok(at.closed());
        assert.equal(at.gate.calls, inHand);
        assert.deepEqual(at.seen.filter((each) => each.kind === 'done'), [{ kind: 'done', open: true }]);
    });
});
