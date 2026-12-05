import { test } from 'node:test';
import assert from 'node:assert/strict';
import { instant, textOf, type Entry } from '@stateforge-labs/session-ledger';
import { evidenceFrom } from '#src/daemon/proposals.ts';
import { LaneRecent } from '#src/recap/application/lane-recent.ts';
import { conversationRegistry } from '#test/fakes/conversation-registry.ts';
import { closeOf, NOW, PANE, proposalWorld, recordOf, said, TAB } from '#test/fakes/proposal-world.ts';
import { boardOf, laneOf, sessionId } from './agent-world.ts';

const NEEDS = 'Which branch should the release ship from?';
const MIN = 60_000;

const userSaid = (text: string): Entry => ({ role: 'user', text: textOf(text), at: instant(NOW - 5 * MIN) });

const switched = (conversations: Readonly<Record<string, readonly Entry[]>>): ReturnType<typeof evidenceFrom> => {
    const board = boardOf(laneOf(PANE, TAB, 's-two'));
    return evidenceFrom(() => board, new LaneRecent(conversationRegistry(conversations), () => Promise.resolve(sessionId('s-two'))));
};

test('the review reads the turns of the proposal\'s own session, also when the pane switched session after the submit', async () => {
    const world = proposalWorld([said('accepted', 'The operator chose release/2.1.')], undefined, switched({ 's-one': [userSaid('Ship from release/2.1, not main.')], 's-two': [userSaid('Let us talk about lunch instead.')] }));
    const record = recordOf(await world.submit(closeOf(world.shortOf(NEEDS), 'answered', 'The operator said to ship from release/2.1.')));
    assert.equal(record.verdict, 'accepted');
    const sent = world.documents[0] ?? '';
    assert.ok(sent.includes('Ship from release/2.1, not main.'), 'the turns of the proposal\'s session are in the input');
    assert.ok(!sent.includes('lunch'), 'the turns of the conversation now in the pane are not');
});

test('a proposal whose session has no reachable transcript is reviewed with no recent turns, and the input says so', async () => {
    const world = proposalWorld([said('rejected', 'Nothing shows it.')], undefined, switched({ 's-two': [userSaid('Let us talk about lunch instead.')] }));
    const record = recordOf(await world.submit(closeOf(world.shortOf(NEEDS), 'answered', 'The operator said to ship from release/2.1.')));
    assert.equal(record.verdict, 'rejected');
    const sent = world.documents[0] ?? '';
    assert.ok(sent.includes('<recent unreachable="yes"'), sent);
    assert.ok(!sent.includes('lunch'));
});
