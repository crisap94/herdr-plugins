import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeFault, FakeHcCore, type Seen } from '@stateforge-labs/herdr-sdk/core/test-kit';
import { storeRead } from '#test/db/support.ts';
import { apiProblems } from '#test/gui-schema-support.ts';
import type { Prompted } from '#src/ports/agents.ts';
import { PaneTypingLease, type Acquired } from '#src/recap/application/typing-lease.ts';
import { withTypingLease } from '#src/recap/application/typing-scope.ts';
import { compactionLine, parseCompactionPiece } from '#src/recap/domain/compaction-plan.ts';
import { duration, instant, must, type Instant, parseMilliseconds } from '@stateforge-labs/session-ledger';
import { paneId } from '#test/support/ids.ts';
import { add, api, PANE, seedRun, startWorld, TAB, TASK, type World } from '#test/desktop-engine-world.ts';

const NEED = 'Which database do we use?';
const SENDING = ['terminal.keys', 'terminal.send', 'terminal.wait'];

let core: FakeHcCore;

before(async () => { core = await FakeHcCore.start(); });
after(async () => { await core.stop(); });

const typed = (): Seen[] => core.seen.filter((call) => SENDING.includes(call.method));
const compactPath = (query: string): string => `/v1/tabs/${encodeURIComponent(TAB)}/compact?${query}`;
const replyPath = (id: string, query: string): string => `/v1/tabs/${encodeURIComponent(TAB)}/needs/${encodeURIComponent(id)}/reply?${query}`;
const query = (fields: Record<string, string>): string => new URLSearchParams(fields).toString();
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

test('Compact queues one operator request for the pane with its note, answers 202, and types nothing itself', async () => {
    const { world } = await seeded();
    try {
        const reply = await api(world, 'POST', compactPath(query({ pane: PANE, note: 'keep hello.txt' })));
        assert.deepEqual([reply.status, reply.body], [202, { queued: true }]);
        assert.deepEqual(apiProblems(reply.body, 'queued'), []);
        assert.deepEqual(world.store.requests.takeCompactions().map((ask) => [ask.tab, ask.pane, ask.note, ask.origin]), [[TAB, PANE, 'keep hello.txt', 'operator']]);
        assert.equal((await api(world, 'POST', compactPath(query({ pane: PANE })))).status, 202);
        assert.deepEqual(world.store.requests.takeCompactions().map((ask) => ask.note), [null]);
        assert.deepEqual(typed(), []);
    } finally { world.close(); }
});

test('Compact refuses a note over 280 characters, a pane the tab does not list, a missing pane, a wrong method and a missing token, and queues nothing', async () => {
    const { world } = await seeded();
    try {
        const long = await api(world, 'POST', compactPath(query({ pane: PANE, note: 'x'.repeat(281) })));
        assert.deepEqual([long.status, long.body], [400, { error: 'note-too-long' }]);
        const strange = await api(world, 'POST', compactPath(query({ pane: 'w9:p9' })));
        assert.deepEqual([strange.status, strange.body], [404, { error: 'unknown-pane' }]);
        assert.deepEqual((await api(world, 'POST', compactPath(''))).body, { error: 'bad-request' });
        assert.equal((await api(world, 'GET', compactPath(query({ pane: PANE })))).status, 405);
        assert.equal((await api(world, 'POST', compactPath(query({ pane: PANE })), null)).status, 401);
        assert.deepEqual(world.store.requests.takeCompactions(), []);
    } finally { world.close(); }
});

test('Reply pastes the text into the pane with one send, then closes the need', async () => {
    const { world, need } = await seeded();
    try {
        const reply = await api(world, 'POST', replyPath(need, query({ pane: PANE, text: 'Use Postgres: it is (already) in prod_db' })));
        assert.deepEqual([reply.status, reply.body], [202, { replied: true, id: need }]);
        assert.deepEqual(apiProblems(reply.body, 'replied'), []);
        assert.deepEqual(typed().map((call) => [call.method, call.params]), [['terminal.send', { terminal: PANE, text: 'Use Postgres: it is (already) in prod_db', if: 'idle' }]]);
        assert.equal(openNeeds(world), 0);
    } finally { world.close(); }
});

test('Reply refuses a fact that is not a need, a need already closed, one that does not exist, an unlisted pane, an empty text and a text over the limit, and sends nothing', async () => {
    const { world, need, now } = await seeded();
    try {
        const body = async (id: string, fields: Record<string, string>): Promise<unknown[]> => { const reply = await api(world, 'POST', replyPath(id, query(fields))); return [reply.status, reply.body]; };
        assert.deepEqual(await body(now, { pane: PANE, text: 'hi' }), [409, { error: 'not-a-need' }]);
        assert.deepEqual(await body('fct_00000000000000000000000000', { pane: PANE, text: 'hi' }), [404, { error: 'unknown-need' }]);
        assert.deepEqual(await body(need, { pane: 'w9:p9', text: 'hi' }), [404, { error: 'unknown-pane' }]);
        assert.deepEqual(await body(need, { pane: PANE, text: '   ' }), [400, { error: 'empty-reply' }]);
        assert.deepEqual(await body(need, { pane: PANE, text: 'y'.repeat(3001) }), [400, { error: 'reply-too-long' }]);
        assert.deepEqual(await body(need, { pane: PANE }), [400, { error: 'bad-request' }]);
        assert.deepEqual(typed(), []);
        assert.equal(openNeeds(world), 1);
        assert.equal((await api(world, 'POST', replyPath(need, query({ pane: PANE, text: 'ok' })))).status, 202);
        assert.deepEqual(await body(need, { pane: PANE, text: 'again' }), [409, { error: 'not-open' }]);
        assert.equal(typed().length, 1);
    } finally { world.close(); }
});

test('Reply to a blocked agent is refused with 409 and the need stays open', async () => {
    const { world, need } = await seeded();
    try {
        core.on('terminal.send', () => { throw new FakeFault(-32000, 'blocked', 'blocked'); });
        const reply = await api(world, 'POST', replyPath(need, query({ pane: PANE, text: 'go' })));
        assert.deepEqual([reply.status, reply.body], [409, { error: 'blocked' }]);
        assert.deepEqual(apiProblems(reply.body, 'error'), []);
        assert.equal(openNeeds(world), 1);
    } finally { world.close(); }
});

test('while one reply is typing into a pane, a second one is refused with 409 and the core sees one send', async () => {
    const { world, need } = await seeded();
    try {
        core.delay('terminal.send', 400);
        const both = await Promise.all([api(world, 'POST', replyPath(need, query({ pane: PANE, text: 'first' }))), api(world, 'POST', replyPath(need, query({ pane: PANE, text: 'second' })))]);
        assert.deepEqual(both.map((reply) => reply.status).toSorted((a, b) => a - b), [202, 409]);
        assert.deepEqual(both.find((reply) => reply.status === 409)?.body, { error: 'typing-busy' });
        assert.deepEqual(apiProblems(both.find((reply) => reply.status === 409)?.body, 'error'), []);
        assert.equal(typed().filter((call) => call.method === 'terminal.send').length, 1);
    } finally { core.delay('terminal.send', 0); world.close(); }
});

test('a core that fails the paste answers 500, leaves the need open and frees the pane, so the next reply goes through', async () => {
    const { world, need } = await seeded();
    try {
        core.on('terminal.send', () => { throw new FakeFault(-32000, 'unavailable', 'unavailable'); });
        assert.equal((await api(world, 'POST', replyPath(need, query({ pane: PANE, text: 'go' })))).status, 500);
        assert.equal(openNeeds(world), 1);
        core.on('terminal.send', () => ({}));
        assert.equal((await api(world, 'POST', replyPath(need, query({ pane: PANE, text: 'go' })))).status, 202);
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
        const reply = await api(world, 'POST', replyPath(need, query({ pane: PANE, text: 'go' })));
        assert.deepEqual([reply.status, reply.body], [409, { error: 'typing-busy' }]);
        assert.equal(typed().filter((call) => call.method === 'terminal.send').length, 0);
        await compacting;
        assert.equal(openNeeds(world), 1);
        assert.equal((await api(world, 'POST', replyPath(need, query({ pane: PANE, text: 'go' })))).status, 202);
    } finally { core.delay('terminal.keys', 0); world.close(); }
});
