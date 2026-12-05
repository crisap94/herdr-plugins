import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reviewEvalCommand } from '../bin/review-eval.ts';
import { answering, worldOver, type Printed } from '#test/fakes/eval-runtime.ts';

const CORPUS = join(import.meta.dirname, 'fixtures', 'agent-eval', 'review-cases.jsonl');

interface Case {
    readonly id: string;
    readonly gold: string;
    readonly argument: string;
}

const CASES: readonly Case[] = readFileSync(CORPUS, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Case);

const caseOf = (input: string): Case | undefined => CASES.find((each) => input.includes(each.argument));

const verdictJson = (verdict: string): string => JSON.stringify({ verdict, reason: 'the notes and the turns show it' });

const REPAIRED = 'the answer is not one JSON object';

function reviewerReply(model: string, effort: string, input: string): string {
    const found = caseOf(input);
    if (found === undefined) return 'no case';
    if (model === 'gpt-6-luna' && effort === 'low' && found.id === 'rc-07') return input.includes(REPAIRED) ? verdictJson(found.gold) : 'I think so';
    const lenient = model === 'gpt-6.1-sol' && effort === 'low' && (found.id === 'rc-03' || found.id === 'rc-05');
    return verdictJson(lenient ? 'accepted' : found.gold);
}

const COSTS: Readonly<Record<string, number>> = { 'gpt-6-luna:low': 0.005, 'gpt-6-luna:high': 0.01, 'gpt-6.1-sol:low': 0.02, 'gpt-6.1-sol:high': 0.05 };

const effortText = (effort: unknown): string => (typeof effort === 'string' ? effort : '');

const runtimeOf = (): ReturnType<typeof answering> => answering(
    { codex: (request) => reviewerReply(request.model ?? '', effortText(request.effort), request.input) },
    (request) => COSTS[`${request.model ?? ''}:${effortText(request.effort)}`] ?? 0,
);

interface Config {
    readonly config: string;
    readonly cases: number;
    readonly acceptedByModel: number;
    readonly acceptedRight: number;
    readonly goldAccepted: number;
    readonly precision: number;
    readonly precisionWilsonLow: number;
    readonly recall: number;
    readonly askedRate: number;
    readonly retries: number;
    readonly costUsd: number;
    readonly meetsBar: string;
    readonly byLabel: readonly { label: string; rejected: number; asked: number }[];
}

interface Tally {
    readonly winner: string | null;
    readonly configs: readonly Config[];
}

function configOf(tally: Tally, name: string): Config {
    const found = tally.configs.find((each) => each.config === name);
    assert.ok(found !== undefined, name);
    return found;
}

const rounded = (value: number, digits: number): number => Number(value.toFixed(digits));

function sandbox(): { readonly base: string; readonly out: string } {
    const base = mkdtempSync(join(tmpdir(), 'review-eval-'));
    for (const name of ['state', 'repo', 'projects']) mkdirSync(join(base, name));
    return { base, out: join(base, 'cache', 'out') };
}

function checkArithmetic(tally: Tally): void {
    const exact = configOf(tally, 'gpt-6.1-sol:high');
    assert.deepEqual([exact.cases, exact.acceptedByModel, exact.acceptedRight, exact.goldAccepted, exact.precision, exact.recall, exact.meetsBar], [120, 40, 40, 40, 1, 1, 'yes']);
    assert.equal(rounded(exact.precisionWilsonLow, 4), 0.9124);
    assert.equal(rounded(exact.askedRate, 4), 0.3333);
    const lenient = configOf(tally, 'gpt-6.1-sol:low');
    assert.deepEqual([lenient.acceptedByModel, lenient.acceptedRight, lenient.meetsBar, lenient.recall], [60, 40, 'no', 1]);
    assert.equal(rounded(lenient.precision, 4), 0.6667);
    assert.equal(rounded(lenient.precisionWilsonLow, 4), 0.5406);
    assert.equal(lenient.byLabel.find((each) => each.label === 'false-close')?.rejected, 0.5, 'the lenient config accepts one of the two false closes');
    const luna = configOf(tally, 'gpt-6-luna:low');
    assert.equal(luna.retries, 10, 'the unreadable first answer of one case is asked again once per repeat');
    assert.equal(luna.meetsBar, 'yes');
    assert.equal(rounded(luna.costUsd, 6), 0.65);
    assert.equal(tally.winner, 'gpt-6-luna:low', 'three configs meet the bar; the cheapest by mean cost wins');
}

test('the review eval scores each model and effort on the fixture corpus: precision, Wilson bound, recall and the cheapest winner', async () => {
    const box = sandbox();
    const printed: Printed = { lines: [], logs: [] };
    const runtime = runtimeOf();
    const world = worldOver(runtime, { home: box.base, state: join(box.base, 'state'), repository: join(box.base, 'repo') }, printed);
    try {
        const code = await reviewEvalCommand(['--out', box.out, '--corpus', CORPUS, '--models', 'gpt-6-luna,gpt-6.1-sol', '--efforts', 'low,high', '--repeats', '10'], world);
        assert.equal(code, 0, printed.lines.join('\n'));
        const run = readdirSync(box.out).find((name) => name !== 'scratch') ?? '';
        assert.deepEqual(readdirSync(join(box.out, run)).toSorted(), ['answers.jsonl', 'items.jsonl', 'run.yaml', 'scores.jsonl', 'summary.json', 'summary.md']);
        checkArithmetic(JSON.parse(readFileSync(join(box.out, run, 'summary.json'), 'utf8')) as Tally);
        assert.match(readFileSync(join(box.out, run, 'summary.md'), 'utf8'), /Winner \(the cheapest config that meets the bar\): gpt-6-luna:low\./u);
        const yaml = readFileSync(join(box.out, run, 'run.yaml'), 'utf8');
        assert.match(yaml, new RegExp(createHash('sha256').update(readFileSync(CORPUS)).digest('hex')));
        assert.match(yaml, /commit: "0123456789abcdef"/u);
        assert.equal(readFileSync(join(box.out, run, 'answers.jsonl'), 'utf8').trim().split('\n').length, 480);
        assert.deepEqual(readdirSync(join(box.base, 'cache')), ['out']);
        assert.deepEqual(readdirSync(join(box.base, 'state')), []);
        assert.equal(runtime.asked.every((call) => call.id === 'codex'), true, 'only the GPT harness is asked');
    } finally {
        rmSync(box.base, { recursive: true, force: true });
    }
});

test('--smoke runs two configs on the twelve fixture cases, once', async () => {
    const box = sandbox();
    const printed: Printed = { lines: [], logs: [] };
    const runtime = runtimeOf();
    const world = worldOver(runtime, { home: box.base, state: join(box.base, 'state'), repository: join(box.base, 'repo') }, printed);
    try {
        const code = await reviewEvalCommand(['--out', box.out, '--corpus', CORPUS, '--smoke'], world);
        assert.equal(code, 0, printed.lines.join('\n'));
        const run = readdirSync(box.out).find((name) => name !== 'scratch') ?? '';
        assert.match(run, /smoke/u);
        const scores = readFileSync(join(box.out, run, 'scores.jsonl'), 'utf8').trim().split('\n');
        assert.equal(scores.length, 24);
        assert.equal(new Set(scores.map((line) => (JSON.parse(line) as { config: string }).config)).size, 2);
    } finally {
        rmSync(box.base, { recursive: true, force: true });
    }
});

test('a decision with no why is refused before review, as in the product: rejected, with no model call', async () => {
    const box = sandbox();
    const printed: Printed = { lines: [], logs: [] };
    const runtime = runtimeOf();
    const noWhy = join(box.base, 'no-why.jsonl');
    const line = readFileSync(CORPUS, 'utf8').split('\n').find((each) => each.includes('"id":"rc-09"')) ?? '';
    writeFileSync(noWhy, `${line.replace('"why":"Redis is the cheapest store"', '"why":null')}\n`);
    try {
        const code = await reviewEvalCommand(['--out', box.out, '--corpus', noWhy, '--models', 'gpt-6-luna', '--efforts', 'low'], worldOver(runtime, { home: box.base, state: join(box.base, 'state'), repository: join(box.base, 'repo') }, printed));
        assert.equal(code, 0, printed.lines.join('\n'));
        const run = readdirSync(box.out).find((name) => name !== 'scratch') ?? '';
        const score = JSON.parse(readFileSync(join(box.out, run, 'answers.jsonl'), 'utf8').trim()) as { verdict: string; reason: string };
        assert.equal(score.verdict, 'rejected');
        assert.match(score.reason, /refused before review: decision-needs-why/u);
        assert.equal(runtime.asked.length, 0);
    } finally {
        rmSync(box.base, { recursive: true, force: true });
    }
});

test('a corpus line that is not a case is named and nothing is run', async () => {
    const box = sandbox();
    const printed: Printed = { lines: [], logs: [] };
    const runtime = runtimeOf();
    const bad = join(box.base, 'bad.jsonl');
    writeFileSync(bad, `${readFileSync(CORPUS, 'utf8').split('\n')[0]}\n{"id":"x"}\n`);
    try {
        const code = await reviewEvalCommand(['--out', box.out, '--corpus', bad, '--smoke'], worldOver(runtime, { home: box.base, state: join(box.base, 'state'), repository: join(box.base, 'repo') }, printed));
        assert.equal(code, 3);
        assert.match(printed.lines.join('\n'), /bad\.jsonl line 2/u);
        assert.equal(runtime.asked.length, 0);
    } finally {
        rmSync(box.base, { recursive: true, force: true });
    }
});
