import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countOf, duration, instant, textOf } from '@stateforge-labs/session-ledger';
import { decidedText, proposalsText, refusalText } from '#src/recap/application/agent-proposal-tools.ts';
import type { ProposalRecord } from '#src/ports/agent-tools.ts';
import { addOf, closeOf, proposalWorld, recordOf, said } from '#test/fakes/proposal-world.ts';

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

const decided = (verdict: 'accepted' | 'rejected' | 'asked', reason: string): ProposalRecord => ({
    id: textOf('pb40678a'),
    shortId: textOf('#pb40678'),
    draft: closeOf(textOf('#295d3d'), 'done'),
    verdict,
    reason: textOf(reason),
    round: countOf(1),
    appliedFact: null,
    createdAt: instant(0),
    decidedAt: instant(1),
});

test('a decided answer ends each sentence with one mark, whether the reviewer\'s reason ends with a period, a question mark or none', () => {
    assert.equal(decidedText(decided('accepted', 'The pipeline passed.')), 'Proposal #pb40678 accepted: The pipeline passed. tab-recap applied it.');
    assert.equal(decidedText(decided('accepted', 'The pipeline passed')), 'Proposal #pb40678 accepted: The pipeline passed. tab-recap applied it.');
    const asked = decidedText(decided('asked', 'Which pipeline passed?'));
    assert.ok(asked.startsWith('Proposal #pb40678 asked: Which pipeline passed? Answer'), asked);
    assert.ok(!/\.\.|\?\./u.test(asked), asked);
});
