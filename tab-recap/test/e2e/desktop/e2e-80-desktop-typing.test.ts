import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeFault, FakeHcCore, type Seen } from '@stateforge-labs/herdr-sdk/core/test-kit';
import { storeRead } from '#test/db/support.ts';
import type { Prompted } from '#src/ports/agents.ts';
import { PaneTypingLease, type Acquired } from '#src/recap/application/typing-lease.ts';
import { withTypingLease } from '#src/recap/application/typing-scope.ts';
import { compactionLine, parseCompactionPiece } from '#src/recap/domain/compaction-plan.ts';
import { duration, instant, must, type Instant, parseMilliseconds, parseNonEmptyText } from '@stateforge-labs/session-ledger';
import { paneIdOf, tabIdOf } from '#src/recap/domain/ids.ts';
import { agentKind, paneId, tabId } from '#test/support/ids.ts';
import { Compaction } from '#src/recap/application/compaction.ts';
import type { CompactionPorts } from '#src/recap/application/compaction-deps.ts';
import type { AgentPanes } from '#src/ports/agents.ts';
import { LaneClaims } from '#src/recap/application/lane-claims.ts';
import { laneFrom } from '#src/recap/domain/lane.ts';
import { seenLane } from '#test/support/seen.ts';
import { oneTask } from '#test/support.ts';
import { en } from '#src/i18n/en.ts';
import { idleClaudePlans } from '#test/fakes/idle-claude-plans.ts';
import { blankRecap, NO_SECTIONS, parseText, targetOf, textOf, type Mark } from '@stateforge-labs/session-ledger';
import { add, PANE, seedRun, startWorld, TAB, TASK, type World } from '#test/desktop-engine-world.ts';
import { requestRows } from '#test/support/request-rows.ts';

const NEED = 'Which database do we use?';
const SENDING = ['terminal.keys', 'terminal.send', 'terminal.wait'];

let core: FakeHcCore;

before(async () => { core = await FakeHcCore.start(); });
after(async () => { await core.stop(); });

const typed = (): Seen[] => core.seen.filter((call) => SENDING.includes(call.method));
interface Answer {
    readonly status: number;
    readonly body: unknown;
}

const replyStatus = (reason: string): number => {
    if (reason === 'unknown-need' || reason === 'unknown-pane') { return 404; }
    return reason === 'reply-too-long' || reason === 'empty-reply' ? 400 : 409;
};

async function replied(world: World, id: string, fields: { readonly pane: string; readonly text: string }): Promise<Answer> {
    const sent = await world.engine.reply(tabIdOf(TAB), paneIdOf(fields.pane), must(parseNonEmptyText(id)), textOf(fields.text));
    if (sent.kind === 'replied') { return { status: 202, body: { replied: true, id: sent.id } }; }
    if (sent.kind === 'unknown') { return { status: 500, body: { error: 'internal' } }; }
    return { status: replyStatus(sent.reason), body: { error: sent.reason } };
}

function compact(world: World, fields: { readonly pane: string; readonly note?: string }): Answer {
    const started = world.engine.compact(tabIdOf(TAB), paneIdOf(fields.pane), textOf(fields.note ?? ''));
    if (started.kind === 'queued') { return { status: 202, body: { queued: true } }; }
    return { status: started.reason === 'unknown-pane' ? 404 : 400, body: { error: started.reason } };
}

const openNeeds = (world: World): number => storeRead(world.store.ledger.openOf(TASK)).filter((fact) => fact.section === 'needs').length;

async function seeded(): Promise<{ world: World; need: string; now: string }> {
    core.seen.length = 0;
    for (const method of SENDING) { core.on(method, () => ({})); }
    const world = await startWorld(core.path);
    seedRun(world, Date.now() - 60_000, [add('needs', NEED), add('now', 'Wiring the form')]);
    const facts = storeRead(world.store.ledger.allOf(TASK));
    const idOf = (text: string): string => facts.find((fact) => fact.text === text)?.id ?? '';
    return { world, need: idOf(NEED), now: idOf('Wiring the form') };
}

test('Compact calls the daemon command for the pane with its note, answers 202, writes no row and types nothing itself', async () => {
    const { world } = await seeded();
    try {
        const reply = compact(world, { pane: PANE, note: 'keep hello.txt' });
        assert.deepEqual([reply.status, reply.body], [202, { queued: true }]);
        const asks = (): readonly Parameters<typeof world.commands.compact>[0][] => world.commands.callsOf('compact').map((call) => call.args[0] as Parameters<typeof world.commands.compact>[0]);
        assert.deepEqual(asks().map((ask) => [ask.tab, ask.pane, ask.note, ask.origin]), [[TAB, PANE, 'keep hello.txt', 'operator']]);
        assert.equal((compact(world, { pane: PANE })).status, 202);
        assert.deepEqual(asks().map((ask) => ask.note), ['keep hello.txt', '']);
        assert.deepEqual(requestRows(world.store).compactions(), []);
        assert.deepEqual(typed(), []);
    } finally { world.close(); }
});

test('Compact refuses a note over 280 characters, a pane the tab does not list, and queues nothing', async () => {
    const { world } = await seeded();
    try {
        const long = compact(world, { pane: PANE, note: 'x'.repeat(281) });
        assert.deepEqual([long.status, long.body], [400, { error: 'note-too-long' }]);
        const strange = compact(world, { pane: 'w9:p9' });
        assert.deepEqual([strange.status, strange.body], [404, { error: 'unknown-pane' }]);
        assert.deepEqual(requestRows(world.store).compactions(), []);
    } finally { world.close(); }
});

test('Reply pastes the text into the pane with one send, then closes the need', async () => {
    const { world, need } = await seeded();
    try {
        const reply = await replied(world, need, { pane: PANE, text: 'Use Postgres: it is (already) in prod_db' });
        assert.deepEqual([reply.status, reply.body], [202, { replied: true, id: need }]);
        assert.deepEqual(typed().map((call) => [call.method, call.params]), [['terminal.send', { terminal: PANE, text: 'Use Postgres: it is (already) in prod_db', if: 'idle' }]]);
        assert.equal(openNeeds(world), 0);
    } finally { world.close(); }
});

test('Reply refuses a fact that is not a need, a need already closed, one that does not exist, an unlisted pane, an empty text and a text over the limit, and sends nothing', async () => {
    const { world, need, now } = await seeded();
    try {
        const body = async (id: string, fields: { pane: string; text: string }): Promise<unknown[]> => { const answer = await replied(world, id, fields); return [answer.status, answer.body]; };
        assert.deepEqual(await body(now, { pane: PANE, text: 'hi' }), [409, { error: 'not-a-need' }]);
        assert.deepEqual(await body('fct_00000000000000000000000000', { pane: PANE, text: 'hi' }), [404, { error: 'unknown-need' }]);
        assert.deepEqual(await body(need, { pane: 'w9:p9', text: 'hi' }), [404, { error: 'unknown-pane' }]);
        assert.deepEqual(await body(need, { pane: PANE, text: '   ' }), [400, { error: 'empty-reply' }]);
        assert.deepEqual(await body(need, { pane: PANE, text: 'y'.repeat(3001) }), [400, { error: 'reply-too-long' }]);
        assert.deepEqual(typed(), []);
        assert.equal(openNeeds(world), 1);
        assert.equal((await replied(world, need, { pane: PANE, text: 'ok' })).status, 202);
        assert.deepEqual(await body(need, { pane: PANE, text: 'again' }), [409, { error: 'not-open' }]);
        assert.equal(typed().length, 1);
    } finally { world.close(); }
});

test('Reply to a blocked agent is refused with 409 and the need stays open', async () => {
    const { world, need } = await seeded();
    try {
        core.on('terminal.send', () => { throw new FakeFault(-32000, 'blocked', 'blocked'); });
        const reply = await replied(world, need, { pane: PANE, text: 'go' });
        assert.deepEqual([reply.status, reply.body], [409, { error: 'blocked' }]);
        assert.equal(openNeeds(world), 1);
    } finally { world.close(); }
});

test('while one reply is typing into a pane, a second one is refused with 409 and the core sees one send', async () => {
    const { world, need } = await seeded();
    try {
        core.delay('terminal.send', 400);
        const both = await Promise.all([replied(world, need, { pane: PANE, text: 'first' }), replied(world, need, { pane: PANE, text: 'second' })]);
        assert.deepEqual(both.map((reply) => reply.status).toSorted((a, b) => a - b), [202, 409]);
        assert.deepEqual(both.find((reply) => reply.status === 409)?.body, { error: 'typing-busy' });
        assert.equal(typed().filter((call) => call.method === 'terminal.send').length, 1);
    } finally { core.delay('terminal.send', 0); world.close(); }
});

test('a busy agent, which hc refuses with status_mismatch, is answered like a blocked one: 409 blocked and the need stays open', async () => {
    const { world, need } = await seeded();
    try {
        core.on('terminal.send', () => { throw new FakeFault(-32000, 'status_mismatch', 'status_mismatch'); });
        const reply = await replied(world, need, { pane: PANE, text: 'go' });
        assert.deepEqual([reply.status, reply.body], [409, { error: 'blocked' }]);
        assert.equal(openNeeds(world), 1);
    } finally { world.close(); }
});

test('a core that fails the paste answers 500, leaves the need open and frees the pane, so the next reply goes through', async () => {
    const { world, need } = await seeded();
    try {
        core.on('terminal.send', () => { throw new FakeFault(-32000, 'unavailable', 'unavailable'); });
        assert.equal((await replied(world, need, { pane: PANE, text: 'go' })).status, 500);
        assert.equal(openNeeds(world), 1);
        core.on('terminal.send', () => ({}));
        assert.equal((await replied(world, need, { pane: PANE, text: 'go' })).status, 202);
        assert.equal(openNeeds(world), 0);
    } finally { world.close(); }
});

test('while a compaction is keying into a pane, a reply to the same pane is refused with 409 typing-busy and the core sees no send', async () => {
    const { world, need } = await seeded();
    try {
        core.delay('terminal.keys', 500);
        const lease = new PaneTypingLease({ tokens: world.fleet, panes: world.fleet, now: (): Instant => instant(Date.now()), pause: (): Promise<void> => Promise.resolve(), log: (): void => undefined });
        const word = must(parseCompactionPiece('/compact '));
        const compacting = withTypingLease({ acquire: (): Promise<Acquired> => lease.acquire(paneId(PANE), must(parseMilliseconds(0))), release: (): Promise<void> => lease.release(paneId(PANE)) }, (): Promise<Prompted> => world.fleet.agents().typeLine(paneId(PANE), compactionLine(word), { enterDelay: duration(0) }));
        await new Promise((resolve) => setTimeout(resolve, 150));
        const reply = await replied(world, need, { pane: PANE, text: 'go' });
        assert.deepEqual([reply.status, reply.body], [409, { error: 'typing-busy' }]);
        assert.equal(typed().filter((call) => call.method === 'terminal.send').length, 0);
        await compacting;
        assert.equal(openNeeds(world), 1);
        assert.equal((await replied(world, need, { pane: PANE, text: 'go' })).status, 202);
    } finally { core.delay('terminal.keys', 0); world.close(); }
});

const NOW = Date.parse('2026-10-07T10:00:00Z');
const BRIEF = 'We kept SQLite.';
const compacted: Mark = { kind: 'compacted', at: instant(NOW + 5000) };

interface Runner {
    readonly compaction: Compaction;
    readonly stages: string[];
    readonly lease: PaneTypingLease;
}

function runnerOn(world: World): Runner {
    const stages: string[] = [];
    const lease = new PaneTypingLease({ tokens: world.fleet, panes: world.fleet, now: (): Instant => instant(Date.now()), pause: (): Promise<void> => Promise.resolve(), log: (): void => undefined });
    const real = world.fleet.agents();
    const agents: AgentPanes = {
        status: (): ReturnType<AgentPanes['status']> => Promise.resolve({ kind: 'agent', agent: agentKind('claude'), status: 'idle' }),
        prompt: (pane, text, wait, behavior): ReturnType<AgentPanes['prompt']> => real.prompt(pane, text, wait, behavior),
        typeLine: (pane, line, behavior): ReturnType<AgentPanes['typeLine']> => real.typeLine(pane, line, behavior),
        askNote: (tab, pane): ReturnType<AgentPanes['askNote']> => real.askNote(tab, pane),
    };
    const recap = { ...blankRecap(tabId(TAB)), tasks: oneTask('x', { ...NO_SECTIONS, goal: textOf('Ship the cart rewrite') }, [PANE]) };
    const deps: CompactionPorts = {
        compactionPlans: idleClaudePlans,
        agents,
        notifier: { notify: (): ReturnType<CompactionPorts['notifier']['notify']> => Promise.resolve({ kind: 'shown' }) },
        records: { readRecap: () => recap },
        ledger: { historyOf: () => [] },
        boundaries: { lastBreakAt: () => null },
        compactions: world.store.compactions,
        settling: { settled: () => Promise.resolve({ kind: 'settled', status: 'idle' }) },
        brief: {
            enabled: () => 'present',
            job: () => textOf('codex · gpt-6-luna · high'),
            write: () => { stages.push(`writing: ${stageNow(world)}`); return Promise.resolve({ text: must(parseText(BRIEF)), why: null }); },
        },
        recent: () => Promise.resolve([{ role: 'user', text: textOf('run the tests') }]),
        now: () => instant(NOW),
        marks: () => Promise.resolve([compacted]),
        pause: () => Promise.resolve(),
        webs: { of: () => null },
        lanes: () => [laneFrom(seenLane({ paneId: PANE, tabId: TAB, workspaceId: 'w1', agent: 'claude' }))],
        listsPane: () => 'present',
        focused: () => Promise.resolve(paneId(PANE)),
        refresh: () => Promise.resolve('refreshed'),
        coverage: () => null,
        decisions: null,
        target: () => targetOf('focused'),
        messages: () => en,
        log: () => undefined,
        typing: lease,
        claims: new LaneClaims(),
        answer: () => undefined,
        events: { lane: () => undefined, inWorkspace: () => undefined },
    };
    return { compaction: new Compaction(deps), stages, lease };
}

const stageNow = (world: World): string => String(world.store.compactions.shownFor(tabId(TAB))[0]?.stage);

test('an operator compaction sent through the daemon command runs on the desktop fleet: the command word is keyed, the guidance is one send, the stages walk, and the pane is free afterwards', { timeout: 30_000 }, async () => {
    const { world, need } = await seeded();
    try {
        const { compaction, stages, lease } = runnerOn(world);
        core.on('terminal.keys', () => { stages.push(`keys: ${stageNow(world)}`); return {}; });
        core.on('terminal.send', () => { stages.push(`send: ${stageNow(world)}`); return {}; });
        assert.equal((compact(world, { pane: PANE })).status, 202);
        const asked = world.commands.callsOf('compact');
        assert.equal(asked.length, 1);
        const row = asked[0]!.args[0] as Parameters<typeof world.commands.compact>[0];
        assert.deepEqual(requestRows(world.store).compactions(), []);
        await compaction.run({ tab: tabId(row.tab), pane: row.pane === null ? null : paneId(row.pane), note: row.note === null ? null : textOf(row.note) });
        assert.deepEqual(typed().map((call) => [call.method, call.params]), [
            ['terminal.keys', { terminal: PANE, keys: ['/', 'c', 'o', 'm', 'p', 'a', 'c', 't', 'space'] }],
            ['terminal.send', { terminal: PANE, text: BRIEF }],
        ]);
        assert.deepEqual(stages, ['writing: briefing', 'keys: compacting', 'send: compacting']);
        assert.equal(stageNow(world), 'compacted');
        assert.equal(await lease.acquire(paneId(PANE), must(parseMilliseconds(0))), 'taken');
        await lease.release(paneId(PANE));
        assert.equal((await replied(world, need, { pane: PANE, text: 'go' })).status, 202);
    } finally { world.close(); }
});

test('a core that fails the keys leaves the compaction failed and frees the pane, so the next compaction and a reply go through', { timeout: 30_000 }, async () => {
    const { world, need } = await seeded();
    try {
        const { compaction, lease } = runnerOn(world);
        core.on('terminal.keys', () => { throw new FakeFault(-32000, 'unavailable', 'unavailable'); });
        await compaction.run({ tab: tabId(TAB), pane: paneId(PANE), note: null });
        assert.notEqual(stageNow(world), 'compacted');
        assert.deepEqual(typed().map((call) => call.method), ['terminal.keys']);
        assert.equal(await lease.acquire(paneId(PANE), must(parseMilliseconds(0))), 'taken');
        await lease.release(paneId(PANE));
        assert.equal((await replied(world, need, { pane: PANE, text: 'go' })).status, 202);
        core.on('terminal.keys', () => ({}));
        core.seen.length = 0;
        await compaction.run({ tab: tabId(TAB), pane: paneId(PANE), note: null });
        assert.deepEqual(typed().map((call) => call.method), ['terminal.keys', 'terminal.send']);
    } finally { world.close(); }
});
