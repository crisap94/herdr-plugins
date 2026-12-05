import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countOf, textOf, usdOf, type Fact } from '@stateforge-labs/session-ledger';
import { restoredOf, setupOf } from '#src/eval/agent/recall-arms.ts';
import { toolsOver, EVAL_CLAIM } from '#src/eval/agent/tool-desk.ts';
import { loopOver, readReply, TOOL_CALL_LIMIT } from '#src/eval/agent/tool-loop.ts';
import type { Cut, RecallItem } from '#src/eval/agent/recall-types.ts';
import type { HarnessRun } from '#src/ports/harness.ts';
import { instant } from '@stateforge-labs/session-ledger';
import { PANE_A, SESSION_A, claim, factIn, worldOf } from './agent/agent-world.ts';

const FACTS: readonly Fact[] = [
    factIn(SESSION_A, 'f1', 'decisions', 'Totals are integer cents', { why: textOf('float rounding broke the invoice export') }),
    factIn(SESSION_A, 'f2', 'decisions', 'The v1 route stays until the mobile app ships'),
    factIn(SESSION_A, 'f3', 'needs', 'Guests keep their basket for 7 days with a cookie'),
];

const ran = (text: string): HarnessRun => ({ kind: 'ran', text: textOf(text), costUsd: usdOf(0.01) });

const scripted = (replies: readonly string[]): { ask: (document: ReturnType<typeof textOf>) => Promise<HarnessRun>; documents: string[] } => {
    const documents: string[] = [];
    return { documents, ask: (document) => { documents.push(document); return Promise.resolve(ran(replies[documents.length - 1] ?? 'ANSWER: none')); } };
};

const relay = async (tool: string, args: Record<string, unknown>): Promise<string> => {
    const answered = await worldOf({ facts: FACTS }).tools.handle({ kind: 'call', caller: claim(PANE_A, SESSION_A), tool, args });
    return answered.kind === 'result' ? answered.text : 'not a result';
};

test('the tool answers the subject reads are byte for byte the answers of the relay tools over the same facts', async () => {
    const world = worldOf({ facts: FACTS });
    const v1 = FACTS.find((fact) => fact.text.includes('v1 route'));
    assert.ok(v1 !== undefined);
    const short = world.ledger.shortIdOf(world.callerOf(PANE_A, SESSION_A), v1.id);
    const { ask, documents } = scripted(['CALL recap_search {"query":"v1 route"}', 'CALL recap_open {}', 'ANSWER: It stays until the mobile app ships.']);
    const looped = await loopOver(ask, toolsOver(FACTS), textOf('FIRST'), TOOL_CALL_LIMIT);
    const [search, open] = [await relay('recap_search', { query: 'v1 route' }), await relay('recap_open', {})];
    assert.equal(looped.turns.length, 2);
    assert.equal(looped.turns[0]?.result, search);
    assert.equal(looped.turns[1]?.result, open);
    assert.ok(search.includes(short), 'the search names the fact by the short id the relay shows');
    assert.ok(search.includes('The v1 route stays until the mobile app ships'));
    assert.equal(looped.text, 'It stays until the mobile app ships.');
    const third = documents[2] ?? '';
    assert.equal(third.includes(`<tool_result n="1">\n${search}\n</tool_result>`), true, 'the next document carries the raw result');
    assert.equal(third.includes(`<tool_result n="2">\n${open}\n</tool_result>`), true);
    assert.equal(looped.costUsd, usdOf(0.03));
});

test('the subject gets at most four calls: a fifth call ends the loop with no answer', async () => {
    const calls = Array.from({ length: 6 }, () => 'CALL recap_open {}');
    const { ask, documents } = scripted(calls);
    const looped = await loopOver(ask, toolsOver(FACTS), textOf('FIRST'), TOOL_CALL_LIMIT);
    assert.equal(looped.turns.length, 4);
    assert.equal(looped.text, null);
    assert.equal(documents.length, 5);
    assert.match(documents[4] ?? '', /You made 4 calls/);
    assert.match(looped.unknown ?? '', /beyond the limit/);
});

test('a reply that starts with CALL is a call; any other reply is the answer, with or without the ANSWER prefix', () => {
    assert.deepEqual(readReply(textOf('CALL recap_search {"query":"x"}')), { kind: 'call', tool: 'recap_search', args: { query: 'x' } });
    assert.deepEqual(readReply(textOf('ANSWER: yes')), { kind: 'answer', text: 'yes' });
    assert.deepEqual(readReply(textOf('  plain words ')), { kind: 'answer', text: 'plain words' });
});

test('the tools of the eval desk are the read tools only and a proposal is refused', async () => {
    const desk = toolsOver(FACTS);
    const listed = await desk.handle({ kind: 'list', caller: EVAL_CLAIM });
    assert.equal(listed.kind, 'tools');
    const cut: Cut = { id: textOf('c'), source: textOf('s'), boundary: countOf(1), at: instant(Date.parse('2026-12-01T10:00:00Z')), lines: [], window: textOf('w'), compaction: textOf('the compaction') };
    const item: RecallItem = { id: textOf('c/q1'), cut: cut.id, kind: 'decision', question: textOf('Why?'), gold: textOf('g'), quote: textOf('q') };
    const restored = await restoredOf(FACTS, cut.at);
    const [a, b, c] = [setupOf('A', cut, item, restored), setupOf('B', cut, item, restored), setupOf('C', cut, item, restored)];
    assert.equal(a.first.includes('<restore>'), false);
    assert.equal(b.first.includes('<restore>'), true);
    assert.equal(a.tools, null);
    assert.equal(b.tools, null);
    assert.notEqual(c.tools, null);
    assert.equal(c.instructions.includes('recap_search'), true);
    assert.equal(c.instructions.includes('recap_propose_add'), false, 'the proposal tools are not offered to the subject');
    const refused = await desk.handle({ kind: 'call', caller: EVAL_CLAIM, tool: 'recap_propose_add', args: { section: 'needs', text: 'x', why: 'y' } });
    assert.notEqual(refused.kind === 'result' ? refused.text.includes('accepted') : false, true);
});
