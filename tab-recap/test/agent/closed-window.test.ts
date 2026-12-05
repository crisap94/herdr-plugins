import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CLOSED_SHOWN_MS, instant, isUnknown, type Instant, type Recap } from '@stateforge-labs/session-ledger';
import { StoreCallerSource } from '#src/adapters/agent/caller-source.ts';
import { StoreAgentLedger } from '#src/adapters/agent/ledger.ts';
import { refusalText } from '#src/recap/application/agent-proposal-tools.ts';
import type { ScopeId } from '#src/recap/domain/ids.ts';
import { MemoryLedger } from '#test/fakes/memory-ledger.ts';
import { NOW, PANE_A, SESSION_A, closedFact, claim, factIn, recapOfSession, scopeOfSession, worldOf } from './agent-world.ts';

const OLD = 'Wait for the staging deploy';
const RECENT = 'Rotate the signing key';

const FACTS = [
    factIn(SESSION_A, 'fa1', 'needs', 'Confirm the price API key'),
    { ...closedFact(SESSION_A, 'fa2', OLD, 'done'), closedAt: instant(NOW - 1_000) },
    { ...closedFact(SESSION_A, 'fa3', RECENT, 'done'), closedAt: instant(NOW + CLOSED_SHOWN_MS - 1_000) },
];

const LATER = NOW + CLOSED_SHOWN_MS + 60_000;

const call = (world: ReturnType<typeof worldOf>, tool: string, args: Readonly<Record<string, unknown>>): Promise<{ text: string; isError: boolean }> =>
    world.tools.handle({ kind: 'call', caller: claim(PANE_A, SESSION_A), tool, args }).then((response) => (response.kind === 'result' ? response : { text: '', isError: true }));

test('a note closed more than two hours ago is not found by recap_search and answers like an id that does not exist', async () => {
    const early = worldOf({ facts: FACTS, now: NOW });
    const found = await call(early, 'recap_search', { query: 'staging deploy' });
    const shortId = /(#[0-9a-f]{6,})/u.exec(found.text)?.[1];
    assert.ok(shortId !== undefined, found.text);
    const world = worldOf({ facts: FACTS, now: LATER });
    const searched = await call(world, 'recap_search', { query: 'staging deploy' });
    assert.match(searched.text, /No note of this conversation matches/u);
    assert.match((await call(world, 'recap_search', { query: 'signing key' })).text, /Rotate the signing key/u);
    const old = await call(world, 'recap_propose_close', { fact: shortId, why: 'done', argument: 'It is done.' });
    const bogus = await call(world, 'recap_propose_close', { fact: '#abcdef', why: 'done', argument: 'It is done.' });
    assert.deepEqual(old, bogus);
    assert.equal(old.text, refusalText('unknown-fact'));
});

test('the agent tools and the proposal review read the same closed window', () => {
    const memory = new MemoryLedger().seed(...FACTS);
    const records = { readRecap: (scope: ScopeId): Recap | null => (scope === scopeOfSession(SESSION_A) ? recapOfSession(SESSION_A) : null) };
    const ledger = new StoreAgentLedger({ records, ledger: memory, now: (): Instant => instant(LATER) });
    const source = new StoreCallerSource({ records, ledger: memory, now: (): Instant => instant(LATER) });
    const caller = worldOf({ facts: FACTS }).callerOf(PANE_A, SESSION_A);
    const tools = ledger.factsOf(caller);
    const review = source.factsOf(caller);
    assert.ok(!isUnknown(tools) && !isUnknown(review));
    assert.deepEqual(tools, review);
    assert.deepEqual(tools.closed.map((fact) => fact.text), [RECENT]);
});
