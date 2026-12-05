import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { textOf } from '@stateforge-labs/session-ledger';
import { AGENT_TOOLS_CLOSING } from '#src/recap/application/agent-restore-ids.ts';
import { HOOK_LIMITS } from '#src/wire/hooks/contract.ts';
import { closeOf, said } from '#test/fakes/proposal-world.ts';
import { adds, feedWorld, type FeedWorld } from './feed-world.ts';

const OLD = 's-old';
const NEW = 's-new';
const MINUTE = 60_000;

const bytes = (text: string | null): number => Buffer.byteLength(text ?? '');

describe('the change feed on a prompt submit', () => {
    let world: FeedWorld;

    beforeEach(async () => {
        world = await feedWorld();
        world.herdrReports(OLD);
        await world.sessionStart(OLD, 'startup');
        world.advance(MINUTE);
        assert.equal((await world.prompt(OLD)).context, null, 'a new session has nothing to be restored with');
        world.advance(MINUTE);
        world.writerRun(OLD, [adds('needs', 'Confirm the totals schema'), adds('decisions', 'Totals are cents')]);
        world.advance(MINUTE);
        assert.match((await world.prompt(OLD)).context ?? '', /new need #[0-9a-z]{6,}: Confirm the totals schema/u);
    });

    afterEach(async () => {
        await world.close();
    });

    test('says nothing when nothing changed, prompt after prompt', async () => {
        for (let turn = 0; turn < 3; turn += 1) {
            world.advance(MINUTE);
            const replied = await world.prompt(OLD);
            assert.equal(replied.status, 200);
            assert.equal(replied.context, null);
        }
    });

    test('says what the writer added and closed since the last prompt, once, with short ids', async () => {
        world.advance(MINUTE);
        world.writerRun(OLD, [adds('needs', 'Pick the rounding rule')]);
        const first = world.factsOf(OLD).find((fact) => fact.text === 'Confirm the totals schema');
        assert.ok(first);
        world.advance(MINUTE);
        world.writerRun(OLD, [{ op: 'close', id: first.id, why: 'done' }]);
        world.advance(MINUTE);
        const fed = (await world.prompt(OLD)).context;
        assert.ok(fed !== null);
        assert.match(fed, /^tab-recap, since your last prompt:/u);
        assert.match(fed, /- new need #[0-9a-z]{6,}: Pick the rounding rule/u);
        assert.match(fed, /- #[0-9a-z]{6,} closed \(done\): Confirm the totals schema/u);
        assert.ok(!fed.includes('Totals are cents'), 'what did not change is not repeated');
        world.advance(MINUTE);
        assert.equal((await world.prompt(OLD)).context, null, 'the next prompt has nothing to say');
    });

    test('says an old fact the writer reworded after the last prompt is updated, not new', async () => {
        const need = world.factsOf(OLD).find((fact) => fact.section === 'needs');
        assert.ok(need);
        world.advance(MINUTE);
        world.writerRun(OLD, [{ op: 'update', id: need.id, text: textOf('Confirm the totals schema and its currency'), why: null, anchor: null }]);
        world.advance(MINUTE);
        const fed = (await world.prompt(OLD)).context;
        assert.ok(fed !== null);
        assert.match(fed, /- updated need #[0-9a-z]{6,}: Confirm the totals schema and its currency/u);
        assert.ok(!fed.includes('new need'), 'a fact that existed at the last prompt is not new');
        world.advance(MINUTE);
        assert.equal((await world.prompt(OLD)).context, null, 'an update is told once');
    });

    test('says an answer the operator gave from the column', async () => {
        const need = world.factsOf(OLD).find((fact) => fact.section === 'needs');
        assert.ok(need);
        world.advance(MINUTE);
        world.operatorAnswers(OLD, need);
        world.advance(MINUTE);
        const fed = (await world.prompt(OLD)).context;
        assert.ok(fed !== null);
        assert.match(fed, /- #[0-9a-z]{6,} closed \(answered\): Confirm the totals schema/u);
        world.advance(MINUTE);
        assert.equal((await world.prompt(OLD)).context, null);
    });

    test('delivers the verdict of a proposal exactly once and does not repeat the fact it applied', async () => {
        const need = world.factsOf(OLD).find((fact) => fact.section === 'needs');
        assert.ok(need);
        world.advance(MINUTE);
        world.writerRun(OLD, [{ op: 'close', id: need.id, why: 'answered' }]);
        world.decide({ short: 'p1a2b3', draft: { kind: 'close', fact: textOf('#fct0'), why: 'answered', argument: textOf('settled'), replyTo: null }, verdict: 'accepted', reason: null, appliedFact: need.id });
        world.decide({ short: 'p4c5d6', draft: { kind: 'add', section: 'needs', text: textOf('Rename the totals file'), why: null, argument: textOf('it is wrong'), replyTo: null }, verdict: 'rejected', reason: 'the goal already covers it' });
        world.advance(MINUTE);
        const fed = (await world.prompt(OLD)).context;
        assert.ok(fed !== null);
        assert.match(fed, /your proposal #p1a2b3 to close .* was accepted/u);
        assert.match(fed, /your proposal #p4c5d6 to add "Rename the totals file" was rejected: the goal already covers it/u);
        assert.ok(!fed.includes('closed (answered)'), 'the fact the proposal closed is told by its verdict only');
        world.advance(MINUTE);
        assert.equal((await world.prompt(OLD)).context, null, 'a verdict is told once');
    });

    test('delivers once the verdict that the real review decided, and the fact it closed only through that verdict', async () => {
        const reviewed = world.reviewed([said('accepted', 'The operator answered it: use cents.')]);
        const need = world.factsOf(OLD).find((fact) => fact.section === 'needs');
        assert.ok(need);
        world.advance(MINUTE);
        const submitted = await reviewed.propose(OLD, closeOf(reviewed.shortOf(OLD, need), 'answered', 'The operator said to use cents.'));
        assert.equal(submitted.kind, 'decided');
        assert.equal(world.factsOf(OLD).find((fact) => fact.id === need.id)?.state, 'closed');
        world.advance(MINUTE);
        const fed = (await world.prompt(OLD)).context;
        assert.ok(fed !== null);
        assert.match(fed, /your proposal #p[0-9a-f]{6,} to close .* was accepted: The operator answered it: use cents\./u);
        assert.ok(!fed.includes('closed (answered)'), 'the fact the review closed is told by its verdict only');
        world.advance(MINUTE);
        assert.equal((await world.prompt(OLD)).context, null, 'a verdict is told once');
    });

    test('keeps the feed within the byte cap and says how many it left out', async () => {
        world.advance(MINUTE);
        world.writerRun(OLD, Array.from({ length: 40 }, (_, at) => adds('needs', `Decide the rounding of line ${at} of the order, then the tax of line ${at}, then the shipping rule that follows from it`)));
        world.advance(MINUTE);
        const fed = (await world.prompt(OLD)).context;
        assert.ok(fed !== null);
        assert.ok(bytes(fed) <= HOOK_LIMITS.feedBytes, `${bytes(fed)} bytes`);
        assert.match(fed, /- and \d+ more: recap_open lists them/u);
    });

    test('is off with TAB_RECAP_HOOKS_FEED=off, and follows TAB_RECAP_AGENT_TOOLS when unset', async () => {
        world.advance(MINUTE);
        world.writerRun(OLD, [adds('needs', 'A new need')]);
        world.advance(MINUTE);
        world.mode('off', 'on');
        assert.equal((await world.prompt(OLD)).context, null);
        world.mode('unset', 'off');
        assert.equal((await world.prompt(OLD)).context, null);
        world.mode('unset', 'on');
        assert.match((await world.prompt(OLD)).context ?? '', /new need #[0-9a-z]{6,}: A new need/u);
    });

    test('writes no cursor for a prompt when the tools are off and the feed is unset', async () => {
        const quiet = await feedWorld();
        try {
            quiet.mode('unset', 'off');
            quiet.herdrReports(OLD);
            await quiet.sessionStart(OLD, 'startup');
            quiet.advance(MINUTE);
            assert.equal((await quiet.prompt(OLD)).context, null);
            assert.equal(quiet.cursorOf(OLD), null);
        } finally {
            await quiet.close();
        }
    });

    test('says nothing for a session of a lane that is not followed', async () => {
        world.advance(MINUTE);
        world.writerRun(OLD, [adds('needs', 'A new need')]);
        world.advance(MINUTE);
        const replied = await world.prompt('s-stranger');
        assert.equal(replied.status, 200);
        assert.equal(replied.context, null);
    });
});

describe('the restore on the first prompt after a /clear or a resume', () => {
    let world: FeedWorld;

    beforeEach(async () => {
        world = await feedWorld();
        world.writerRun(OLD, [adds('needs', 'Confirm the totals schema'), adds('decisions', 'Totals are cents')]);
        world.herdrReports(OLD);
        world.advance(MINUTE);
        world.herdrReports(NEW);
    });

    afterEach(async () => {
        await world.close();
    });

    test('answers the previous session\'s facts once, within the restore budget, and then only the feed', async () => {
        assert.equal((await world.sessionStart(NEW, 'clear')).context, null, 'the SessionStart itself stays silent');
        world.advance(MINUTE);
        const restored = (await world.prompt(NEW)).context;
        assert.ok(restored !== null);
        assert.match(restored, /Confirm the totals schema/u);
        assert.match(restored, /Totals are cents/u);
        assert.ok(bytes(restored) <= HOOK_LIMITS.contextBytes);
        world.advance(MINUTE);
        assert.equal((await world.prompt(NEW)).context, null, 'the restore comes once');
        world.advance(MINUTE);
        world.writerRun(NEW, [adds('needs', 'Wire the totals into the cart')]);
        world.advance(MINUTE);
        assert.match((await world.prompt(NEW)).context ?? '', /new need #[0-9a-z]{6,}: Wire the totals into the cart/u, 'and the feed follows');
    });

    test('also answers after a resume', async () => {
        await world.sessionStart(NEW, 'resume');
        world.advance(MINUTE);
        assert.match((await world.prompt(NEW)).context ?? '', /Confirm the totals schema/u);
    });

    test('with the agent tools on, the restore after a resume starts each note with its short id and ends with the tools line', async () => {
        world.mode('on', 'on');
        await world.sessionStart(NEW, 'resume');
        world.advance(MINUTE);
        const restored = (await world.prompt(NEW)).context ?? '';
        assert.match(restored, /#[0-9a-f]{6,} Confirm the totals schema/u);
        assert.match(restored, /#[0-9a-f]{6,} Totals are cents/u);
        assert.ok(restored.trimEnd().endsWith(AGENT_TOOLS_CLOSING), 'the restore names the tools');
        assert.ok(bytes(restored) <= HOOK_LIMITS.contextBytes);
    });

    test('with the agent tools off, the restore after a resume has no short ids and no tools line', async () => {
        world.mode('on', 'off');
        await world.sessionStart(NEW, 'resume');
        world.advance(MINUTE);
        const restored = (await world.prompt(NEW)).context ?? '';
        assert.match(restored, /Confirm the totals schema/u);
        assert.doesNotMatch(restored, /#[0-9a-f]{6,} Confirm/u);
        assert.ok(!restored.includes(AGENT_TOOLS_CLOSING));
    });

    test('answers nothing after a clear with TAB_RECAP_HOOKS_RESTORE=off, and then only the feed', async () => {
        world.restoreMode('off');
        await world.sessionStart(NEW, 'clear');
        world.advance(MINUTE);
        assert.equal((await world.prompt(NEW)).context, null);
        world.advance(MINUTE);
        world.writerRun(NEW, [adds('needs', 'Wire the totals into the cart')]);
        world.advance(MINUTE);
        assert.match((await world.prompt(NEW)).context ?? '', /new need #[0-9a-z]{6,}: Wire the totals into the cart/u);
    });

    test('answers nothing when the pane held no facts before', async () => {
        const fresh = await feedWorld();
        try {
            fresh.herdrReports(NEW);
            await fresh.sessionStart(NEW, 'clear');
            fresh.advance(MINUTE);
            assert.equal((await fresh.prompt(NEW)).context, null);
        } finally {
            await fresh.close();
        }
    });

    test('answers nothing for a session whose start the daemon never saw', async () => {
        world.advance(MINUTE);
        assert.equal((await world.prompt(NEW)).context, null);
    });

    test('is the one SessionStart left silent: a compaction restore is the compaction hook\'s', async () => {
        const replied = await world.sessionStart(NEW, 'compact');
        assert.equal(replied.status, 200);
        world.advance(MINUTE);
        assert.equal((await world.prompt(NEW)).context, null);
    });
});
