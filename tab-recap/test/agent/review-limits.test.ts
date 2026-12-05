import { test } from 'node:test';
import assert from 'node:assert/strict';
import { duration } from '@stateforge-labs/session-ledger';
import { AGENT_LIMITS } from '#src/wire/agent/contract.ts';
import { addOf, closeOf, proposalWorld, recordOf, said } from '#test/fakes/proposal-world.ts';

const NEXT = 'Write the migration for sessions';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

test('a fourth proposal of one chain is refused rounds also when the agent replies to an older round', async () => {
    const world = proposalWorld([said('asked', 'Evidence?'), said('rejected', 'Still none.'), said('asked', 'One more try.'), said('asked', 'Not reached.')]);
    const fact = world.shortOf(NEXT);
    const one = recordOf(await world.submit(closeOf(fact, 'done', 'Done.')));
    const two = recordOf(await world.submit(closeOf(fact, 'done', 'Really done.', one.shortId)));
    const three = recordOf(await world.submit(closeOf(fact, 'done', 'Done, I swear.', two.shortId)));
    assert.deepEqual([one.round, two.round, three.round], [1, 2, 3]);
    assert.deepEqual(await world.submit(closeOf(fact, 'done', 'Back to the first.', one.shortId)), { kind: 'refused', reason: 'rounds' });
    assert.deepEqual(await world.submit(closeOf(fact, 'done', 'Back to the second.', two.shortId)), { kind: 'refused', reason: 'rounds' });
    assert.equal(world.documents.length, 3, 'the refused rounds never reached the model');
});

test('two replies to the same round are rounds two and three of one chain, and a third reply is refused', async () => {
    const world = proposalWorld([said('asked', 'Evidence?'), said('asked', 'More.'), said('asked', 'More again.')]);
    const fact = world.shortOf(NEXT);
    const one = recordOf(await world.submit(closeOf(fact, 'done', 'Done.')));
    const two = recordOf(await world.submit(closeOf(fact, 'done', 'Reply.', one.shortId)));
    const three = recordOf(await world.submit(closeOf(fact, 'done', 'Another reply.', one.shortId)));
    assert.deepEqual([one.round, two.round, three.round], [1, 2, 3]);
    assert.deepEqual(await world.submit(closeOf(fact, 'done', 'A third reply.', one.shortId)), { kind: 'refused', reason: 'rounds' });
});

test('the twenty-first review of one session within a rolling hour is refused too-many-reviews, and one is possible again as the hour passes', async () => {
    const world = proposalWorld(Array.from({ length: 22 }, () => said('rejected', 'Not shown.')));
    assert.equal(AGENT_LIMITS.reviewsPerHour, 20);
    for (let at = 1; at <= 20; at += 1) {
        assert.equal(recordOf(await world.submit(addOf('next', `A distinct thing number ${at} to do`))).verdict, 'rejected');
        await world.time.advance(duration(MINUTE));
    }
    assert.deepEqual(await world.submit(addOf('next', 'The twenty-first different thing')), { kind: 'refused', reason: 'too-many-reviews' });
    assert.equal(world.documents.length, 20, 'the refused proposal never reached the model');
    await world.time.advance(duration(HOUR - 20 * MINUTE + 1));
    assert.equal(recordOf(await world.submit(addOf('next', 'The twenty-first different thing'))).verdict, 'rejected');
});
