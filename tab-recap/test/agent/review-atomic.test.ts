import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addOf, proposalWorld, recordOf, said } from '#test/fakes/proposal-world.ts';

const TAGGING = 'Tag the release once the migration is merged';

test('when the decision cannot be stored the accepted add is not left in the ledger either, and the next try applies it once', async () => {
    const world = proposalWorld([said('accepted', 'The last turns make the tag the next step.'), said('accepted', 'The last turns make the tag the next step.')]);
    world.store.db.exec("CREATE TRIGGER no_decisions BEFORE UPDATE OF verdict ON proposal BEGIN SELECT RAISE(ABORT, 'the disk is full'); END");
    const lost = await world.submit(addOf('next', TAGGING));
    assert.equal(lost.kind, 'unknown');
    assert.deepEqual(world.facts().filter((fact) => fact.text === TAGGING), [], 'no fact without its decision');
    assert.deepEqual(world.proposals.of(world.caller), [], 'no decision without its fact');
    assert.ok(world.logs.some((line) => line.includes('the disk is full')), world.logs.join('\n'));
    assert.deepEqual(world.republished, []);
    world.store.db.exec('DROP TRIGGER no_decisions');
    const record = recordOf(await world.submit(addOf('next', TAGGING)));
    assert.equal(record.verdict, 'accepted');
    assert.equal(world.facts().filter((fact) => fact.text === TAGGING).length, 1);
    assert.equal(record.appliedFact, world.factNamed(TAGGING).id);
});
