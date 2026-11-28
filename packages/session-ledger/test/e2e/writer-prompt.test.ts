import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    brand,
    instant,
    parseCount,
    must,
    RECONCILE_LINES,
    recapInstructions,
    rubricOf,
    rubricTextOf,
    RUBRIC,
    RUBRIC_TEXT,
    filledWith,
    partText,
    rubricText,
    type ScopeWords,
    textOf,
    TRANSCRIPT_BUDGET,
    writerAsk,
    writerContext,
    type Count,
    type RecapRequest,
} from '@stateforge-labs/session-ledger';

const count = brand<number, 'Count'>;
const NOW = 1_700_000_000_000;

const wordsOf = (scope: string, unit: string, thread: string, example: string): ScopeWords => ({ scope: textOf(scope), unit: textOf(unit), thread: textOf(thread), example: textOf(example) });

const WORDS = wordsOf('work area', 'area', 'strand', 'billing area');
const OTHER = wordsOf('coding session', 'session', 'session', 'db session');

const requestOf = (turn: string, turns: number): RecapRequest => ({
    input: {
        scope: { id: textOf('scope-1'), now: instant(NOW), zone: textOf('UTC') },
        agents: [],
        tasks: [],
        ledgers: [],
        notes: [],
        transcripts: [{ agent: textOf('claude'), entries: Array.from({ length: turns }, (_, index) => ({ role: 'user' as const, text: textOf(`${turn} ${index}`) })) }],
    },
    language: textOf('en'),
    previousLanguage: textOf('en'),
});

const bufferAsk = (request: RecapRequest, limit: Count, words: ScopeWords): { instructions: string; input: string } => {
    const rules = recapInstructions(request, words);
    let budget: Count = TRANSCRIPT_BUDGET;
    let input: string = writerContext(request, budget);
    while (Buffer.byteLength(input) + Buffer.byteLength(rules) > limit && budget > 0) {
        budget = must(parseCount(budget < 500 ? 0 : Math.floor(budget / 2)));
        input = writerContext(request, budget);
    }
    return { instructions: rules, input };
};

test('the engine prompt text holds placeholders and names no host scope word', () => {
    assert.match(recapInstructions(requestOf('hi', 1), WORDS), /ONE work area\. The area may hold several coding agents/);
    assert.match(RUBRIC_TEXT, /\{\{thread\}\} label/);
    assert.match(RUBRIC_TEXT, /unrelated \{\{example\}\} alone/);
    assert.match(RECONCILE_LINES.join('\n'), /<candidates> lists what an earlier pass read/);
    assert.ok(!/\b(tab|lane|pane|herdr)\b/i.test(RUBRIC_TEXT));
    assert.ok(!/\b(tab|lane|pane|herdr)\b/i.test(recapInstructions(requestOf('hi', 1), WORDS)));
});

test('each host fills the same text with its own words, and no placeholder is left', () => {
    for (const words of [WORDS, OTHER]) {
        const rules = recapInstructions(requestOf('hi', 1), words);
        assert.ok(!rules.includes('{{'));
        assert.ok(rules.includes(`ONE ${words.scope}. The ${words.unit} may hold`));
        assert.ok(rules.includes(rubricOf(words).items) && rules.includes(rubricOf(words).sections));
        assert.ok(rubricTextOf(words).includes(`Leave the unrelated ${words.example} alone: it is not part of this task.`));
        assert.ok(rubricTextOf(words).includes(`a ${words.thread} label before a colon`));
    }
    const retry = recapInstructions({ ...requestOf('hi', 1), retry: { refused: [], tasks: false } as unknown as NonNullable<RecapRequest['retry']> }, OTHER);
    assert.match(retry, /ledger of a coding session were refused/);
    assert.deepEqual(Object.keys(RUBRIC), ['items', 'sections', 'whole']);
    assert.equal(filledWith(textOf('a {{scope}} and {{unit}}'), OTHER), 'a coding session and session');
    assert.deepEqual(rubricText(RUBRIC_TEXT), RUBRIC);
    assert.match(partText(RUBRIC_TEXT, textOf('Whole recap')), /^- \*\*coverage\*\*/);
    assert.equal(partText(RUBRIC_TEXT, textOf('Missing part')), '');
});

test('writerAsk counts bytes like the old Buffer count, even for a lone surrogate', () => {
    const lone = `x \ud800 y \udc00 z é€😀`;
    assert.equal(new TextEncoder().encode(lone).byteLength, Buffer.byteLength(lone));
    const request = requestOf(`${lone} ${'filler '.repeat(40)}`, 400);
    const full = bufferAsk(request, count(Number.MAX_SAFE_INTEGER), WORDS);
    const total = Buffer.byteLength(full.input) + Buffer.byteLength(full.instructions);
    for (const limit of [total, total - 1, Math.floor(total / 2), Math.floor(total / 7), 1]) {
        const asked = writerAsk(request, count(limit), WORDS);
        assert.deepEqual(asked, bufferAsk(request, count(limit), WORDS), `limit ${limit}`);
    }
});

test('writerAsk keeps the whole transcript at no limit, halves the budget under a limit and stops at zero', () => {
    const request = requestOf('filler '.repeat(60), 600);
    const whole = writerAsk(request, null, WORDS);
    assert.equal(whole.input, writerContext(request, TRANSCRIPT_BUDGET));
    assert.equal(whole.instructions, recapInstructions(request, WORDS));
    const total = Buffer.byteLength(whole.input) + Buffer.byteLength(whole.instructions);
    assert.equal(writerAsk(request, count(total), WORDS).input, whole.input);
    assert.equal(writerAsk(request, count(total - 1), WORDS).input, writerContext(request, count(30_000)));
    assert.equal(writerAsk(request, count(1), WORDS).input, writerContext(request, count(0)));
    assert.ok(Buffer.byteLength(writerAsk(request, count(20_000), WORDS).input) < Buffer.byteLength(whole.input));
});

test('writerAsk drops a budget under 500 straight to zero instead of halving it again', () => {
    const request = requestOf('w', 3000);
    const rules = Buffer.byteLength(recapInstructions(request, WORDS));
    const at = (budget: number): number => rules + Buffer.byteLength(writerContext(request, count(budget)));
    assert.ok(at(0) < at(234) && at(234) < at(468));
    assert.equal(writerAsk(request, count(at(468) - 1), WORDS).input, writerContext(request, count(0)));
});
