import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { add } from '../support/engine-world.ts';
import { handoffWorld, SOURCE, TARGET, type HandoffWorld } from '../support/handoff-world.ts';
import { SESSION, TAB } from '../support/recap-daemon-world.ts';

const LEDGER = JSON.stringify({ ops: [
    add('goal', 'Add a cart to the shop', 'Add a cart to the shop'),
    add('needs', 'Confirm the totals schema', 'Confirm the totals schema'),
    add('next', 'Run the gate', 'Run the gate'),
] });

describe('a handoff from a lane whose recap lives in its session scope', () => {
    let world: HandoffWorld;

    before(async () => {
        world = await handoffWorld({ answers: [LEDGER], env: { TAB_RECAP_SESSION_SCOPES: 'on' } });
    });

    after(async () => {
        await world.close();
    });

    test('the view holds no run of its own: the only run is the session scope\'s', () => {
        assert.deepEqual(world.recap.rows('SELECT tab_id FROM chapter WHERE id IN (SELECT chapter_id FROM run)'), [{ tab_id: `ss:claude:${SESSION}` }]);
        assert.deepEqual(world.recap.rows(`SELECT id FROM fact WHERE tab_id = '${TAB}'`), []);
    });

    test('the daemon delivers the scope\'s open set to the target, not a ledger-empty refusal', { timeout: 30_000 }, async () => {
        const ran = world.recap.world.command('handoff', '--from', SOURCE, '--to', TARGET);
        const sent = await world.prompted();
        const done = await ran;
        assert.equal(done.code, 0, done.stderr);
        assert.match(sent, /^last run: \d{4}-\d\d-\d\d \d\d:\d\dZ, after a turn$/mu);
        assert.ok(['Add a cart to the shop', 'Confirm the totals schema', 'Run the gate'].every((text) => sent.includes(text)), sent);
        assert.deepEqual(world.recap.rows('SELECT outcome, reason FROM handoff_answer_readable'), [{ outcome: 'delivered', reason: null }]);
    });
});
