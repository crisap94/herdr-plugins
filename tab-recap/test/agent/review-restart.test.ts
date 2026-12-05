import { test } from 'node:test';
import assert from 'node:assert/strict';
import { duration } from '@stateforge-labs/session-ledger';
import { wireProposals } from '#src/daemon/proposals.ts';
import { emptyBoard } from '#src/recap/domain/board.ts';
import { closeOf, hold, proposalWorld, recordOf, said } from '#test/fakes/proposal-world.ts';

const NEEDS = 'Which branch should the release ship from?';

test('a proposal still pending when the daemon stops is gone when it starts again, and the agent tools stay absent when the slot is off', async () => {
    const world = proposalWorld([said('accepted', 'Not reached.')]);
    hold(world);
    const waiting = world.submit(closeOf(world.shortOf(NEEDS), 'answered', 'The operator answered.'), duration(45_000));
    await world.time.advance(duration(45_000));
    assert.equal(recordOf(await waiting).verdict, 'pending');
    assert.equal(world.store.proposals.pending().length, 1);
    const parts = { store: world.store, reviewer: (): null => null, board: emptyBoard, recent: { ofSession: (): Promise<null> => Promise.resolve(null) }, clock: world.time.clock, timers: world.time.timers, republish: (): void => undefined, log: (): void => undefined };
    assert.equal(wireProposals({ ...parts, on: () => 'absent' }), null);
    assert.equal(world.store.proposals.pending().length, 1, 'with the tools off the start touches no row');
    const restarted = wireProposals({ ...parts, on: () => 'present' });
    assert.ok(restarted !== null);
    assert.deepEqual(world.store.proposals.pending(), []);
    assert.deepEqual(restarted.of(world.caller), []);
});
