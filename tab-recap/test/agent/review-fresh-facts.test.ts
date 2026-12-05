import { test } from 'node:test';
import assert from 'node:assert/strict';
import { instant, textOf } from '@stateforge-labs/session-ledger';
import { tabIdOf } from '#src/recap/domain/ids.ts';
import { ADD, addOf, NOW, proposalWorld, recordOf, said, TAB } from '#test/fakes/proposal-world.ts';

const TAGGING = 'Tag the release once the migration is merged';

test('a fact the writer adds while the review runs refuses the same accepted add through the gates and leaves one copy', async () => {
    const world = proposalWorld([said('accepted', 'The last turns make the tag the next step.')]);
    world.held.during = (): void => {
        world.held.during = null;
        const op = ADD('next', TAGGING);
        if (op.op === 'add') {
            world.store.additions.add({ scope: tabIdOf(TAB), key: textOf('t1') }, instant(NOW), textOf('en'), op);
        }
    };
    const record = recordOf(await world.submit(addOf('next', TAGGING)));
    assert.equal(record.verdict, 'rejected');
    assert.ok(String(record.reason).includes('the ledger gates refused it'), String(record.reason));
    assert.ok(String(record.reason).includes('repeats'), String(record.reason));
    assert.equal(record.appliedFact, null);
    assert.equal(world.facts().filter((fact) => fact.text === TAGGING).length, 1);
});
