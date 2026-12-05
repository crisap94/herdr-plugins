import { test } from 'node:test';
import assert from 'node:assert/strict';
import { duration } from '@stateforge-labs/session-ledger';
import { proposalsText, refusalText } from '#src/recap/application/agent-proposal-tools.ts';
import { addOf, proposalWorld, recordOf, said } from '#test/fakes/proposal-world.ts';

const MINUTE = 60_000;

test('with no model set for the proposal review the agent gets a final refusal that names the review as off, and no row is made', async () => {
    const world = proposalWorld([said('accepted', 'Not reached.')]);
    world.reviewerOff.value = true;
    const answer = await world.submit(addOf('next', 'Tag the release once the migration is merged'));
    assert.deepEqual(answer, { kind: 'refused', reason: 'review-off' });
    const text = refusalText('review-off');
    assert.ok(text.includes('off on this machine'), text);
    assert.ok(text.includes('final'), text);
    assert.ok(!/try again|retry/iu.test(text), text);
    assert.deepEqual(world.proposals.of(world.caller), []);
    assert.equal(world.documents.length, 0);
});

test('recap_proposals lists the newest proposal first', async () => {
    const world = proposalWorld([said('rejected', 'Not shown.'), said('rejected', 'Not shown.'), said('rejected', 'Not shown.')]);
    for (const text of ['The first different thing', 'The second different thing', 'The third different thing']) {
        recordOf(await world.submit(addOf('next', text)));
        await world.time.advance(duration(MINUTE));
    }
    const lines = proposalsText(world.proposals.of(world.caller)).split('\n');
    assert.equal(lines[0], 'Your proposals, newest first:');
    assert.deepEqual(lines.slice(1).map((line) => /(first|second|third)/u.exec(line)?.[1]), ['third', 'second', 'first']);
});
