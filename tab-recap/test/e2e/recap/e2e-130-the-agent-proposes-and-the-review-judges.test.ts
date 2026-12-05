import { test } from 'node:test';
import assert from 'node:assert/strict';
import { duration, instant, textOf } from '@stateforge-labs/session-ledger';
import type { AgentCaller } from '#src/ports/agent-tools.ts';
import { tabIdOf } from '#src/recap/domain/ids.ts';
import { addOf, closeOf, hold, NOW, proposalWorld, recordOf, said, TAB } from '#test/fakes/proposal-world.ts';

const NEEDS = 'Which branch should the release ship from?';
const NEXT = 'Write the migration for sessions';

test('an accepted close is applied through the gates, the column is redrawn and the agent gets the verdict', async () => {
    const world = proposalWorld([said('accepted', 'The operator answered it: release/2.1.')]);
    const answer = await world.submit(closeOf(world.shortOf(NEEDS), 'answered', 'The operator said to ship from release/2.1.'));
    assert.equal(answer.kind, 'decided');
    const record = recordOf(answer);
    assert.equal(record.verdict, 'accepted');
    assert.equal(record.reason, 'The operator answered it: release/2.1.');
    assert.equal(record.appliedFact, world.factNamed(NEEDS).id);
    assert.equal(world.factNamed(NEEDS).state, 'closed');
    assert.equal(world.factNamed(NEEDS).closedWhy, 'answered');
    assert.ok(world.republished.includes(tabIdOf(TAB)), 'the tab is published again');
    const sent = world.documents[0] ?? '';
    assert.ok(sent.startsWith('<proposal_review_input version="1">'), 'the review reads the versioned input');
    assert.ok(sent.includes('kind="close"') && sent.includes(`fact="${world.shortOf(NEEDS)}"`), 'the proposal names the fact by its short id');
    assert.ok(sent.includes('Ship from release/2.1, not main.'), 'the lane\'s last turns are in the input');
    assert.ok(sent.includes('Keep sessions in SQLite'), 'the open facts are in the input');
});

test('an accepted add becomes a fact on the latest run, and the column is redrawn', async () => {
    const world = proposalWorld([said('accepted', 'The last turns make the tag the next step.')]);
    const record = recordOf(await world.submit(addOf('next', 'Tag the release once the migration is merged')));
    assert.equal(record.verdict, 'accepted');
    const added = world.factNamed('Tag the release once the migration is merged');
    assert.equal(added.state, 'open');
    assert.equal(added.section, 'next');
    assert.equal(record.appliedFact, added.id);
    assert.ok(world.republished.includes(tabIdOf(TAB)));
});

test('a rejected close answers why and the fact stays open', async () => {
    const world = proposalWorld([said('rejected', 'Nothing in the last turns shows the migration was written.')]);
    const record = recordOf(await world.submit(closeOf(world.shortOf(NEXT), 'done', 'I wrote it.')));
    assert.equal(record.verdict, 'rejected');
    assert.equal(record.reason, 'Nothing in the last turns shows the migration was written.');
    assert.equal(record.appliedFact, null);
    assert.equal(world.factNamed(NEXT).state, 'open');
    assert.deepEqual(world.republished, []);
});

test('asked, then a reply round with the evidence is accepted; the review sees the earlier round', async () => {
    const world = proposalWorld([said('asked', 'Show where the operator chose the branch.'), said('accepted', 'The operator chose release/2.1 in the last turn.')]);
    const first = recordOf(await world.submit(closeOf(world.shortOf(NEEDS), 'answered', 'It is settled.')));
    assert.equal(first.verdict, 'asked');
    assert.equal(world.factNamed(NEEDS).state, 'open');
    const second = recordOf(await world.submit(closeOf(world.shortOf(NEEDS), 'answered', 'The operator wrote: Ship from release/2.1, not main.', first.shortId)));
    assert.equal(second.verdict, 'accepted');
    assert.equal(second.round, 2);
    assert.equal(world.factNamed(NEEDS).state, 'closed');
    const sent = world.documents[1] ?? '';
    assert.ok(sent.includes('<round round="1" verdict="asked">') && sent.includes('Show where the operator chose the branch.'), 'the second review reads the first round');
});

test('a model that accepts what the ledger gates refuse gets a rejected verdict with the gate\'s reason', async () => {
    const world = proposalWorld([said('accepted', 'It looks done.'), said('accepted', 'It is worth keeping.')]);
    const answered = recordOf(await world.submit(closeOf(world.shortOf(NEXT), 'answered', 'It was answered.')));
    assert.equal(answered.verdict, 'rejected');
    assert.ok(String(answered.reason).includes('not a question'), String(answered.reason));
    assert.equal(world.factNamed(NEXT).state, 'open');
    const twin = recordOf(await world.submit(addOf('next', 'Write the migration for the sessions table')));
    assert.equal(twin.verdict, 'rejected');
    assert.ok(String(twin.reason).includes('repeats'), String(twin.reason));
    assert.deepEqual(world.republished, []);
});

test('a fourth round of one chain is refused rounds', async () => {
    const world = proposalWorld([said('asked', 'Evidence?'), said('rejected', 'Still none.'), said('asked', 'One more try.')]);
    const fact = world.shortOf(NEXT);
    const one = recordOf(await world.submit(closeOf(fact, 'done', 'Done.')));
    const two = recordOf(await world.submit(closeOf(fact, 'done', 'Really done.', one.shortId)));
    const three = recordOf(await world.submit(closeOf(fact, 'done', 'Done, I swear.', two.shortId)));
    assert.deepEqual([one.round, two.round, three.round], [1, 2, 3]);
    const fourth = await world.submit(closeOf(fact, 'done', 'Please.', three.shortId));
    assert.deepEqual(fourth, { kind: 'refused', reason: 'rounds' });
    assert.equal(world.documents.length, 3, 'the refused round never reached the model');
});

test('a sixth pending proposal of one session is refused too-many-pending', async () => {
    const world = proposalWorld(Array.from({ length: 5 }, () => said('rejected', 'Not shown.')));
    const held = hold(world);
    for (let at = 1; at <= 5; at += 1) {
        const waiting = world.submit(addOf('next', `A distinct thing number ${at} to do`), duration(10));
        await world.time.advance(duration(10));
        assert.equal((await waiting).kind, 'pending');
    }
    assert.deepEqual(await world.submit(addOf('next', 'The sixth one that is different again')), { kind: 'refused', reason: 'too-many-pending' });
    held.release();
    await world.settled();
    assert.equal(world.proposals.of(world.caller).filter((record) => record.verdict === 'rejected').length, 5);
    assert.equal((await world.submit(addOf('next', 'Now there is room for another thing'))).kind, 'unknown', 'the script is spent, so the review gives nothing');
});

test('past the wait the answer is pending; the verdict is then listed by of and decidedSince', async () => {
    const world = proposalWorld([said('accepted', 'It is shown in the last turns.')]);
    const held = hold(world);
    const waiting = world.submit(closeOf(world.shortOf(NEEDS), 'answered', 'The operator answered.'), duration(45_000));
    await world.time.advance(duration(45_000));
    const answer = await waiting;
    assert.equal(answer.kind, 'pending');
    const record = recordOf(answer);
    assert.equal(record.verdict, 'pending');
    assert.deepEqual(world.proposals.decidedSince(world.caller, instant(NOW)), []);
    held.release();
    await world.settled();
    const listed = world.proposals.of(world.caller);
    assert.deepEqual(listed.map((each) => [each.id, each.verdict]), [[record.id, 'accepted']]);
    assert.deepEqual(world.proposals.decidedSince(world.caller, instant(NOW)).map((each) => each.id), [record.id]);
    assert.equal(world.factNamed(NEEDS).state, 'closed');
});

test('a proposal without a checked session, the goal, a decision without a why, an unknown fact and a closed one are refused', async () => {
    const world = proposalWorld([said('accepted', 'Shown.')]);
    const unchecked: AgentCaller = { ...world.caller, sessionCheck: 'absent' };
    assert.deepEqual(await world.proposals.submit(unchecked, addOf('next', 'Something to do'), duration(10)), { kind: 'refused', reason: 'no-session' });
    assert.deepEqual(await world.submit(addOf('decisions', 'Use a queue')), { kind: 'refused', reason: 'decision-needs-why' });
    assert.deepEqual(await world.submit(closeOf(textOf('#abcdef'), 'done')), { kind: 'refused', reason: 'unknown-fact' });
    const goal = recordOf(await world.submit(closeOf(world.shortOf('Ship the login rewrite'), 'done', 'Shipped.')));
    assert.equal(goal.verdict, 'rejected');
    assert.equal(world.factNamed('Ship the login rewrite').state, 'open');
    assert.equal(world.documents.length, 0, 'the goal never reaches the model');
    const short = world.shortOf(NEEDS);
    assert.equal(recordOf(await world.submit(closeOf(short, 'answered'))).verdict, 'accepted');
    assert.deepEqual(await world.submit(closeOf(short, 'answered')), { kind: 'refused', reason: 'fact-closed' });
    assert.deepEqual(await world.submit(closeOf(short, 'answered', 'Again.', textOf('#pffffff'))), { kind: 'refused', reason: 'unknown-reply' });
});

test('an answer that is not readable is asked for once more; two bad ones leave nothing pending', async () => {
    const world = proposalWorld(['I think it is fine.', said('rejected', 'Not shown.'), 'nope', JSON.stringify({ verdict: 'accepted', reason: Array.from({ length: 30 }, () => 'word').join(' ') })]);
    const first = recordOf(await world.submit(addOf('next', 'Review the rollback path')));
    assert.equal(first.verdict, 'rejected');
    assert.equal(world.documents.length, 2);
    assert.ok((world.documents[1] ?? '').includes('<previous-answer>\nI think it is fine.'), 'the retry shows the refused answer');
    const lost = await world.submit(addOf('next', 'Check the cache headers'));
    assert.equal(lost.kind, 'unknown');
    assert.deepEqual(world.proposals.of(world.caller).map((record) => record.verdict), ['rejected'], 'the lost proposal is not kept pending');
});

test('an argument over its limit is cut, and one review at a time runs per scope', async () => {
    const world = proposalWorld([said('rejected', 'Not shown.'), said('rejected', 'Not shown.')]);
    const held = hold(world);
    const long = 'x'.repeat(2_000);
    const one = world.submit(addOf('next', 'First thing to check', null, long), duration(10));
    const two = world.submit(addOf('next', 'Second different thing to look at', null, 'short'), duration(10));
    await world.time.advance(duration(10));
    assert.deepEqual([(await one).kind, (await two).kind], ['pending', 'pending']);
    assert.equal(world.documents.length, 0, 'the held review has not started the second');
    held.release();
    await world.settled();
    const listed = world.proposals.of(world.caller);
    assert.equal(listed[0]?.draft.argument.length, 1_200);
    assert.deepEqual(listed.map((record) => record.verdict), ['rejected', 'rejected']);
});
