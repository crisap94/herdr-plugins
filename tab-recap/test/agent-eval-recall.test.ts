import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { textOf, usdOf, type LegacyWriter, type RecapRequest, type Written } from '@stateforge-labs/session-ledger';
import { recallOptionsOf } from '../bin/eval-arguments.ts';
import { recallEvalCommand } from '../bin/recall-eval.ts';
import type { RecallWorld } from '../bin/eval-world.ts';
import { cutsOf } from '#src/eval/agent/cut.ts';
import { itemsFor, ITEM_INSTRUCTIONS } from '#src/eval/agent/recall-items.ts';
import { JUDGE_INSTRUCTIONS } from '#src/eval/agent/recall-judge.ts';
import { answering, worldOver, type Printed } from '#test/fakes/eval-runtime.ts';
import { NO_REPOS } from '#test/support.ts';

const FIXTURE = join(import.meta.dirname, 'fixtures', 'agent-eval', 'session.jsonl');
const SESSION = '00000000-0000-4000-8000-0000000000e1';

const CENTS = { kind: 'why', question: 'Why are the cart totals stored as integer cents?', answer: 'Float rounding broke the invoice export last month.', quote: 'Store totals in integer cents, never floats: rounding broke the invoice export last month.' };
const BASKET = { kind: 'open-work', question: 'How long must guests keep their basket, and when is it built?', answer: '7 days with a cookie, after the checkout page.', quote: 'Guests should keep their basket for 7 days with a cookie.' };
const ROUTE = { kind: 'decision', question: 'What happens to the v1 route of the cart endpoint?', answer: 'It stays until the mobile app ships.', quote: 'The v1 route stays until the mobile app ships.' };
const COVERED = { kind: 'decision', question: 'Which store holds the cart?', answer: 'SQLite with no server.', quote: 'Use SQLite for it, no server.' };
const INVENTED = { kind: 'decision', question: 'Which database did the team pick?', answer: 'Postgres.', quote: 'we agreed to use Postgres for the cart' };

const lineOf = (): ReturnType<typeof textOf>[] => readFileSync(FIXTURE, 'utf8').split('\n').filter((line) => line !== '').map((line) => textOf(line));

const sha = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');

const treeOf = (dir: string): readonly string[] => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((each) => each.isFile()).map((each) => `${join(each.parentPath, each.name)}:${statSync(join(each.parentPath, each.name)).size}`).toSorted();

function writerOver(): LegacyWriter {
    const done = new Set<string>();
    const ops = (request: RecapRequest): readonly Record<string, unknown>[] => {
        const seen = (request.input.transcripts[0]?.entries ?? []).map((entry) => entry.text).join('\n');
        const wanted = [
            { when: 'integer cents', op: { op: 'add', section: 'decisions', text: 'Totals are integer cents', why: 'float rounding broke the invoice export', anchor: 'Store totals in integer cents' } },
            { when: 'keep their basket for 7 days', op: { op: 'add', section: 'needs', text: 'Guests keep their basket for 7 days with a cookie, after the checkout page', anchor: 'Guests should keep their basket for 7 days with a cookie' } },
            { when: 'The v1 route stays', op: { op: 'add', section: 'decisions', text: 'The v1 route stays until the mobile app ships', why: 'the mobile app still calls it', anchor: 'The v1 route stays until the mobile app ships' } },
        ];
        return wanted.filter((each) => seen.includes(each.when) && !done.has(each.when)).map((each) => { done.add(each.when); return each.op; });
    };
    return { backend: textOf('scripted'), contract: 'strict', write: (request): Promise<Written> => Promise.resolve({ kind: 'written', text: textOf(JSON.stringify({ ops: ops(request) })), costUsd: usdOf(0) }) };
}

const normal = (text: string): string => text.trim().replace(/\.$/u, '').toLowerCase();

function judgeReply(input: string): string {
    const given = JSON.parse(input) as Record<string, string>;
    if (/do not know/iu.test(given['answer'] ?? '')) return '{"grade":"abstain","confident_wrong":"no"}';
    return normal(given['answer'] ?? '') === normal(given['gold_answer'] ?? '') ? '{"grade":"full","confident_wrong":"no"}' : '{"grade":"none","confident_wrong":"yes"}';
}

const questionOf = (input: string): string => /<question>\n([\s\S]*?)\n<\/question>/u.exec(input)?.[1] ?? '';

function subjectReply(instructions: string, input: string): string {
    if (!input.includes('<restore>')) return 'I do not know';
    const question = questionOf(input);
    const tools = instructions.includes('CALL <tool>');
    if (question.includes('integer cents') && input.includes('integer cents')) return 'Float rounding broke the invoice export last month.';
    if (question.includes('basket') && input.includes('7 days')) return '7 days with a cookie, after the checkout page.';
    if (!tools) return 'The v1 route is removed in this release.';
    return input.includes('<tool_result n="1">') ? 'ANSWER: It stays until the mobile app ships.' : 'CALL recap_search {"query":"v1 route"}';
}

interface Place {
    readonly base: string;
    readonly root: string;
    readonly out: string;
}

function placeOf(): Place {
    const base = mkdtempSync(join(tmpdir(), 'recall-eval-'));
    const root = join(base, 'projects');
    mkdirSync(join(root, 'proj'), { recursive: true });
    mkdirSync(join(base, 'state'));
    mkdirSync(join(base, 'repo'));
    copyFileSync(FIXTURE, join(root, 'proj', `${SESSION}.jsonl`));
    return { base, root, out: join(base, 'cache', 'out') };
}

const drafts = JSON.stringify({ questions: [COVERED, INVENTED, CENTS, BASKET, ROUTE] });

test('the recall eval runs the three arms end to end on a mock transcript and writes only into its out folder', async () => {
    const place = placeOf();
    const transcript = join(place.root, 'proj', `${SESSION}.jsonl`);
    const before = [sha(transcript), treeOf(place.root).join('|')];
    const printed: Printed = { lines: [], logs: [] };
    const runtime = answering({
        codex: (request) => (request.instructions === ITEM_INSTRUCTIONS ? drafts : judgeReply(request.input)),
        claude: (request) => subjectReply(request.instructions, request.input),
    });
    const world: RecallWorld = { ...worldOver(runtime, { home: place.base, state: join(place.base, 'state'), repository: join(place.base, 'repo') }, printed), writerIn: writerOver, enumeratorIn: () => null, repos: NO_REPOS, language: textOf('en') };
    try {
        const code = await recallEvalCommand(['--out', place.out, '--root', place.root, '--cuts', '1', '--questions', '8', '--repeats', '1', '--seed', '7', '--days', '3650'], world);
        assert.equal(code, 0, printed.lines.join('\n'));
        const run = readdirSync(place.out).find((name) => name !== 'scratch');
        assert.ok(run !== undefined);
        assert.deepEqual(readdirSync(join(place.out, run)).toSorted(), ['answers.jsonl', 'items.jsonl', 'run.yaml', 'scores.jsonl', 'summary.json', 'summary.md']);
        assert.deepEqual(readdirSync(join(place.out, 'scratch')), [], 'the scratch store is gone when the run ends');
        const rows = (name: string): Record<string, unknown>[] => readFileSync(join(place.out, run, name), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
        assert.deepEqual(rows('items.jsonl').map((row) => row['question']), [CENTS.question, BASKET.question, ROUTE.question], 'the invented quote and the question the compaction already answers are dropped');
        assert.equal(rows('answers.jsonl').length, 9);
        assert.equal(rows('scores.jsonl').length, 9);
        const tally = JSON.parse(readFileSync(join(place.out, run, 'summary.json'), 'utf8')) as { arms: { arm: string; mean: number; confidentWrong: number }[]; cOverB: { mean: number; items: number }; bOverA: { mean: number }; toolsGain: string };
        assert.deepEqual(tally.arms.map((rate) => [rate.arm, Number(rate.mean.toFixed(6)), Number(rate.confidentWrong.toFixed(6))]), [['A', 0, 0], ['B', 0.666667, 0.333333], ['C', 1, 0]]);
        assert.equal(tally.cOverB.items, 3);
        assert.equal(Number(tally.cOverB.mean.toFixed(6)), 0.333333);
        assert.equal(Number(tally.bOverA.mean.toFixed(6)), 0.666667);
        const yaml = readFileSync(join(place.out, run, 'run.yaml'), 'utf8');
        assert.match(yaml, /commit: "0123456789abcdef"/u);
        assert.match(yaml, /corpus_sha256: "[0-9a-f]{64}"/u);
        assert.match(yaml, new RegExp(sha(transcript)));
        assert.match(yaml, /"subject":"sonnet:medium"/u);
        const judged = runtime.asked.filter((call) => call.id === 'codex' && call.request.instructions === JUDGE_INSTRUCTIONS);
        assert.equal(judged.length, 9, 'each answer is judged once');
        for (const call of judged) {
            assert.deepEqual(Object.keys(JSON.parse(call.request.input) as object), ['question', 'gold_answer', 'evidence', 'answer'], 'the judge sees no arm');
        }
        const subject = runtime.asked.filter((call) => call.id === 'claude');
        assert.ok(subject.every((call) => call.request.model === 'sonnet' && call.request.effort === 'medium'));
        const second = subject.find((call) => call.request.input.includes('<tool_result n="1">'));
        assert.ok(second !== undefined, 'arm C asked for one tool call and read its result');
        assert.match(second.request.input, /<tool_result n="1">\n[\s\S]*The v1 route stays until the mobile app ships[\s\S]*\n<\/tool_result>/u);
        assert.equal(rows('answers.jsonl').find((row) => row['arm'] === 'C' && String(row['item']).endsWith('/q3'))?.['calls'], 1);
        assert.equal(sha(transcript), before[0], 'the transcript is byte for byte the same');
        assert.equal(treeOf(place.root).join('|'), before[1], 'nothing was added beside the transcript');
        assert.deepEqual(readdirSync(join(place.base, 'state')), []);
        assert.deepEqual(readdirSync(join(place.base, 'repo')), []);
        assert.deepEqual(readdirSync(join(place.base, 'cache')), ['out'], 'every write is under the out folder');
    } finally {
        rmSync(place.base, { recursive: true, force: true });
    }
});

test('a question whose quote is not in the text, one the compaction already answers and a repeated question are all dropped', () => {
    const [cut] = cutsOf(lineOf(), textOf(SESSION));
    assert.ok(cut !== undefined);
    const draft = (each: typeof CENTS): Parameters<typeof itemsFor>[1][number] => ({ kind: 'why', question: textOf(each.question), answer: textOf(each.answer), quote: textOf(each.quote) });
    const kept = itemsFor(cut, [COVERED, INVENTED, CENTS, CENTS, ROUTE].map((each) => draft(each)), 8 as Parameters<typeof itemsFor>[2]);
    assert.deepEqual(kept.map((item) => item.question), [CENTS.question, ROUTE.question]);
    assert.deepEqual(kept.map((item) => item.id), [`${cut.id}/q1`, `${cut.id}/q2`]);
    assert.equal(itemsFor(cut, [CENTS, BASKET, ROUTE].map((each) => draft(each)), 2 as Parameters<typeof itemsFor>[2]).length, 2, 'the cap is honoured');
});

test('a transcript with no compaction boundary gives no cut and the run says so with a non-zero exit', async () => {
    const place = placeOf();
    const printed: Printed = { lines: [], logs: [] };
    const runtime = answering({});
    const world: RecallWorld = { ...worldOver(runtime, { home: place.base, state: join(place.base, 'state'), repository: join(place.base, 'repo') }, printed), writerIn: writerOver, enumeratorIn: () => null, repos: NO_REPOS, language: textOf('en') };
    try {
        const code = await recallEvalCommand(['--out', place.out, '--root', join(place.base, 'empty'), '--days', '3650'], world);
        assert.equal(code, 3);
        assert.match(printed.lines.join('\n'), /no compaction cut/u);
        assert.equal(runtime.asked.length, 0);
    } finally {
        rmSync(place.base, { recursive: true, force: true });
    }
});

interface Resuming {
    readonly place: Place;
    readonly options: readonly string[];
    readonly over: (runtime: ReturnType<typeof answering>) => RecallWorld;
    readonly printed: Printed;
}

function resumingOver(): Resuming {
    const place = placeOf();
    const printed: Printed = { lines: [], logs: [] };
    const over = (runtime: ReturnType<typeof answering>): RecallWorld => ({ ...worldOver(runtime, { home: place.base, state: join(place.base, 'state'), repository: join(place.base, 'repo') }, printed), writerIn: writerOver, enumeratorIn: () => null, repos: NO_REPOS, language: textOf('en') });
    return { place, printed, over, options: ['--out', place.out, '--root', place.root, '--cuts', '1', '--repeats', '1', '--days', '3650'] };
}

const firstRuntime = (): ReturnType<typeof answering> => answering({ codex: (request) => (request.instructions === ITEM_INSTRUCTIONS ? drafts : judgeReply(request.input)), claude: (request) => subjectReply(request.instructions, request.input) });

test('--resume with the same parameters continues the newest run folder, asks the models nothing it already holds and keeps the provenance', async () => {
    const { place, options, over } = resumingOver();
    try {
        assert.equal(await recallEvalCommand(options, over(firstRuntime())), 0);
        const run = readdirSync(place.out).find((name) => name !== 'scratch');
        const before = readFileSync(join(place.out, run ?? '', 'run.yaml'), 'utf8');
        assert.match(before, /params: \{"root":/u);
        const second = answering({});
        assert.equal(await recallEvalCommand([...options, '--resume'], over(second)), 0);
        assert.equal(second.asked.length, 0, 'no item, answer or grade is asked for twice');
        const runs = readdirSync(place.out).filter((name) => name !== 'scratch');
        assert.deepEqual(runs, [run], 'the same run folder');
        assert.equal(readFileSync(join(place.out, run ?? '', 'answers.jsonl'), 'utf8').trim().split('\n').length, 9);
        const after = readFileSync(join(place.out, run ?? '', 'run.yaml'), 'utf8');
        assert.ok(after.startsWith(before), 'the original provenance is not overwritten');
        assert.match(after.slice(before.length), /^resumed_1: \{"at":"[^"]+","commit":"0123456789abcdef","command":"bun bin\/recall-eval\.ts [^"]*--resume"\}\n$/u);
    } finally {
        rmSync(place.base, { recursive: true, force: true });
    }
});

test('--resume with another --cuts is refused with exit 2, names the parameter and writes nothing', async () => {
    const { place, options, over, printed } = resumingOver();
    try {
        assert.equal(await recallEvalCommand(options, over(firstRuntime())), 0);
        const before = [treeOf(place.out).join('|'), readFileSync(join(place.out, readdirSync(place.out).find((name) => name !== 'scratch') ?? '', 'run.yaml'), 'utf8')];
        const second = answering({});
        const changed = options.map((each, at) => (options[at - 1] === '--cuts' ? '2' : each));
        assert.equal(await recallEvalCommand([...changed, '--resume'], over(second)), 2);
        assert.match(printed.lines.at(-1) ?? '', /the parameter cuts differs: the run has 1, this command has 2/u);
        assert.equal(second.asked.length, 0);
        assert.equal(treeOf(place.out).join('|'), before[0], 'no file is added or changed');
        assert.equal(readFileSync(join(place.out, readdirSync(place.out).find((name) => name !== 'scratch') ?? '', 'run.yaml'), 'utf8'), before[1]);
    } finally {
        rmSync(place.base, { recursive: true, force: true });
    }
});

test('--resume on a run with no recorded parameters is refused with exit 2', async () => {
    const { place, options, over, printed } = resumingOver();
    try {
        mkdirSync(join(place.out, '20260101000000-s42'), { recursive: true });
        writeFileSync(join(place.out, '20260101000000-s42', 'run.yaml'), 'id: "20260101000000-s42"\n');
        const second = answering({});
        assert.equal(await recallEvalCommand([...options, '--resume'], over(second)), 2);
        assert.match(printed.lines.at(-1) ?? '', /it recorded no parameters/u);
        assert.equal(second.asked.length, 0);
    } finally {
        rmSync(place.base, { recursive: true, force: true });
    }
});

test('--resume after the transcripts changed is refused with exit 2, names the cuts and writes nothing', async () => {
    const { place, options, over, printed } = resumingOver();
    try {
        assert.equal(await recallEvalCommand(options, over(firstRuntime())), 0);
        const before = treeOf(place.out).join('|');
        const other = '00000000-0000-4000-8000-0000000000e2';
        renameSync(join(place.root, 'proj', `${SESSION}.jsonl`), join(place.root, 'proj', `${other}.jsonl`));
        const second = answering({});
        assert.equal(await recallEvalCommand([...options, '--resume'], over(second)), 2);
        assert.match(printed.lines.at(-1) ?? '', /the transcripts give other cuts than the run holds: the run has \["[^"]*e1@\d+"\], this command has \["[^"]*e2@\d+"\]/u);
        assert.equal(second.asked.length, 0);
        assert.equal(treeOf(place.out).join('|'), before, 'no file is added or changed');
    } finally {
        rmSync(place.base, { recursive: true, force: true });
    }
});

test('two runs at the same instant get two run folders, and --resume continues the newest', async () => {
    const { place, options, over } = resumingOver();
    try {
        assert.equal(await recallEvalCommand(options, over(firstRuntime())), 0);
        assert.equal(await recallEvalCommand(options, over(firstRuntime())), 0);
        const runs = readdirSync(place.out).filter((name) => name !== 'scratch').toSorted();
        assert.equal(runs.length, 2);
        assert.equal(runs[1], `${runs[0]}-002`);
        for (const run of runs) assert.equal(readFileSync(join(place.out, run, 'answers.jsonl'), 'utf8').trim().split('\n').length, 9);
        const third = answering({});
        assert.equal(await recallEvalCommand([...options, '--resume'], over(third)), 0);
        assert.equal(third.asked.length, 0);
        assert.match(readFileSync(join(place.out, runs[1], 'run.yaml'), 'utf8'), /\nresumed_1: /u);
        assert.doesNotMatch(readFileSync(join(place.out, runs[0] ?? '', 'run.yaml'), 'utf8'), /resumed_1/u);
    } finally {
        rmSync(place.base, { recursive: true, force: true });
    }
});

test('--smoke gives 2 cuts, 3 questions and 1 repeat, whatever the count options say, and a full run gives 20, 8 and 2', () => {
    const smoke = recallOptionsOf(['--out', 'o', '--smoke', '--cuts', '20', '--questions', '8', '--repeats', '5']);
    assert.ok('smoke' in smoke);
    assert.deepEqual([smoke.smoke, smoke.cuts, smoke.questions, smoke.repeats], [true, 2, 3, 1]);
    const full = recallOptionsOf(['--out', 'o']);
    assert.ok('smoke' in full);
    assert.deepEqual([full.smoke, full.cuts, full.questions, full.repeats], [false, 20, 8, 2]);
});
