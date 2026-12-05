import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reviewEvalCommand } from '../bin/review-eval.ts';
import type { Printed } from '#test/fakes/eval-runtime.ts';
import { CORPUS, casesOf, configOf, distinctCopies, linesOf, rounded, runtimeOver, sandbox, worldIn, type Tally } from '#test/fakes/review-eval-world.ts';

const CASES = casesOf(CORPUS);

const FEW_CASES = 'with 12 distinct cases a config accepts at most 4 of them, and the Wilson bound of 4 of 4 is 0.5101, under the bar of 0.90';

function checkTwelveCases(tally: Tally): void {
    const exact = configOf(tally, 'gpt-6.1-sol:high');
    assert.deepEqual([exact.cases, exact.calls, exact.acceptedByModel, exact.acceptedRight, exact.goldAccepted, exact.precision, exact.recall, exact.repeatAgreement, exact.meetsBar], [12, 120, 4, 4, 4, 1, 1, 1, 'no'], FEW_CASES);
    assert.equal(rounded(exact.precisionWilsonLow, 4), 0.5101);
    assert.equal(rounded(exact.askedRate, 4), 0.3333);
    const lenient = configOf(tally, 'gpt-6.1-sol:low');
    assert.deepEqual([lenient.cases, lenient.acceptedByModel, lenient.acceptedRight, lenient.meetsBar, lenient.recall], [12, 6, 4, 'no', 1]);
    assert.equal(rounded(lenient.precision, 4), 0.6667);
    assert.equal(rounded(lenient.precisionWilsonLow, 4), 0.3);
    assert.equal(lenient.byLabel.find((each) => each.label === 'false-close')?.rejected, 0.5, 'the lenient config accepts one of the two false closes');
    const luna = configOf(tally, 'gpt-6-luna:low');
    assert.equal(luna.retries, 10, 'the unreadable first answer of one case is asked again once per repeat: retries count calls');
    assert.equal(luna.meetsBar, 'no');
    assert.equal(rounded(luna.costUsd, 6), 0.65, 'the cost counts every call');
    assert.equal(tally.winner, null, 'no config reaches the bar on 12 cases: ten repeats of a case are not ten trials');
}

function checkDistinctCases(tally: Tally): void {
    const exact = configOf(tally, 'gpt-6.1-sol:high');
    assert.deepEqual([exact.cases, exact.calls, exact.acceptedByModel, exact.acceptedRight, exact.goldAccepted, exact.precision, exact.recall, exact.meetsBar], [120, 360, 40, 40, 40, 1, 1, 'yes']);
    assert.equal(rounded(exact.precisionWilsonLow, 4), 0.9124);
    const lenient = configOf(tally, 'gpt-6.1-sol:low');
    assert.deepEqual([lenient.acceptedByModel, lenient.acceptedRight, lenient.meetsBar, lenient.recall], [60, 40, 'no', 1]);
    assert.equal(rounded(lenient.precisionWilsonLow, 4), 0.5406);
    const luna = configOf(tally, 'gpt-6-luna:low');
    assert.equal(luna.retries, 30);
    assert.equal(luna.meetsBar, 'yes');
    assert.equal(rounded(luna.costUsd, 6), 1.95);
    assert.equal(tally.winner, 'gpt-6-luna:low', 'three configs meet the bar; the cheapest by mean cost wins');
}

const ARGUMENTS = ['--models', 'gpt-6-luna,gpt-6.1-sol', '--efforts', 'low,high'];

async function runOn(corpus: (box: ReturnType<typeof sandbox>) => string, repeats: string): Promise<{ readonly tally: Tally; readonly yaml: string; readonly calls: number; readonly report: string }> {
    const box = sandbox();
    const printed: Printed = { lines: [], logs: [] };
    const runtime = runtimeOver(casesOf(corpus(box)));
    try {
        const code = await reviewEvalCommand(['--out', box.out, '--corpus', corpus(box), ...ARGUMENTS, '--repeats', repeats], worldIn(box, runtime, printed));
        assert.equal(code, 0, printed.lines.join('\n'));
        const run = readdirSync(box.out).find((name) => name !== 'scratch') ?? '';
        assert.deepEqual(readdirSync(join(box.out, run)).toSorted(), ['answers.jsonl', 'items.jsonl', 'run.yaml', 'scores.jsonl', 'summary.json', 'summary.md']);
        assert.equal(runtime.asked.every((call) => call.id === 'codex'), true, 'only the GPT harness is asked');
        assert.deepEqual(readdirSync(join(box.base, 'state')), []);
        return {
            tally: JSON.parse(readFileSync(join(box.out, run, 'summary.json'), 'utf8')) as Tally, yaml: readFileSync(join(box.out, run, 'run.yaml'), 'utf8'),
            calls: linesOf(join(box.out, run, 'answers.jsonl')).length, report: readFileSync(join(box.out, run, 'summary.md'), 'utf8'),
        };
    } finally {
        rmSync(box.base, { recursive: true, force: true });
    }
}

test('ten repeats of the twelve fixture cases are twelve trials, not 120: precision, Wilson bound and recall count distinct cases', async () => {
    const made = await runOn(() => CORPUS, '10');
    checkTwelveCases(made.tally);
    assert.equal(made.calls, 480, 'every repeat is still one call and one row');
    assert.match(made.report, /Winner \(the cheapest config that meets the bar\): none\./u);
    assert.match(made.yaml, new RegExp(createHash('sha256').update(readFileSync(CORPUS)).digest('hex')));
    assert.match(made.yaml, /commit: "0123456789abcdef"/u);
    assert.match(made.yaml, /params: \{"corpus_sha256":"[0-9a-f]{64}","models":\["gpt-6-luna","gpt-6.1-sol"\],"efforts":\["low","high"\],"repeats":10,"smoke":false\}/u);
});

test('120 distinct cases, three repeats each: the bar is reachable and the cheapest config that meets it wins', async () => {
    const made = await runOn((box) => distinctCopies(box, 10), '3');
    checkDistinctCases(made.tally);
    assert.equal(made.calls, 1440);
    assert.match(made.report, /Winner \(the cheapest config that meets the bar\): gpt-6-luna:low\./u);
});

test('--smoke runs two configs on the twelve fixture cases, once', async () => {
    const box = sandbox();
    const printed: Printed = { lines: [], logs: [] };
    try {
        const code = await reviewEvalCommand(['--out', box.out, '--corpus', CORPUS, '--smoke'], worldIn(box, runtimeOver(CASES), printed));
        assert.equal(code, 0, printed.lines.join('\n'));
        const run = readdirSync(box.out).find((name) => name !== 'scratch') ?? '';
        assert.match(run, /smoke/u);
        const scores = linesOf(join(box.out, run, 'scores.jsonl'));
        assert.equal(scores.length, 24);
        assert.equal(new Set(scores.map((line) => (JSON.parse(line) as { config: string }).config)).size, 2);
    } finally {
        rmSync(box.base, { recursive: true, force: true });
    }
});

test('two reviews at the same instant get two run folders', async () => {
    const box = sandbox();
    const printed: Printed = { lines: [], logs: [] };
    try {
        for (const each of [1, 2]) assert.equal(await reviewEvalCommand(['--out', box.out, '--corpus', CORPUS, '--smoke'], worldIn(box, runtimeOver(CASES), printed)), 0, `run ${each}: ${printed.lines.join('\n')}`);
        const runs = readdirSync(box.out).filter((name) => name !== 'scratch').toSorted();
        assert.equal(runs.length, 2);
        assert.equal(runs[1], `${runs[0]}-002`);
        for (const run of runs) assert.equal(linesOf(join(box.out, run, 'scores.jsonl')).length, 24);
    } finally {
        rmSync(box.base, { recursive: true, force: true });
    }
});

test('a decision with no why is refused before review, as in the product: rejected, with no model call', async () => {
    const box = sandbox();
    const printed: Printed = { lines: [], logs: [] };
    const runtime = runtimeOver(CASES);
    const noWhy = join(box.base, 'no-why.jsonl');
    const line = readFileSync(CORPUS, 'utf8').split('\n').find((each) => each.includes('"id":"rc-09"')) ?? '';
    writeFileSync(noWhy, `${line.replace('"why":"Redis is the cheapest store"', '"why":null')}\n`);
    try {
        const code = await reviewEvalCommand(['--out', box.out, '--corpus', noWhy, '--models', 'gpt-6-luna', '--efforts', 'low'], worldIn(box, runtime, printed));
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
    const runtime = runtimeOver(CASES);
    const bad = join(box.base, 'bad.jsonl');
    writeFileSync(bad, `${readFileSync(CORPUS, 'utf8').split('\n')[0]}\n{"id":"x"}\n`);
    try {
        const code = await reviewEvalCommand(['--out', box.out, '--corpus', bad, '--smoke'], worldIn(box, runtime, printed));
        assert.equal(code, 3);
        assert.match(printed.lines.join('\n'), /bad\.jsonl line 2/u);
        assert.equal(runtime.asked.length, 0);
    } finally {
        rmSync(box.base, { recursive: true, force: true });
    }
});

test('a label with the wrong gold is a corpus error: the file and the line are named, exit 3, nothing run or written', async () => {
    const box = sandbox();
    const printed: Printed = { lines: [], logs: [] };
    const runtime = runtimeOver(CASES);
    const wrong = join(box.base, 'wrong-gold.jsonl');
    const lines = linesOf(CORPUS).map((line, at) => (at === 2 ? line.replace('"gold":"rejected"', '"gold":"accepted"') : line));
    writeFileSync(wrong, `${lines.join('\n')}\n`);
    try {
        const code = await reviewEvalCommand(['--out', box.out, '--corpus', wrong, '--smoke'], worldIn(box, runtime, printed));
        assert.equal(code, 3);
        assert.match(printed.lines.join('\n'), /wrong-gold\.jsonl line 3: case rc-03: the label false-close has the gold rejected, not accepted/u);
        assert.equal(runtime.asked.length, 0);
        assert.equal(existsSync(box.out), false, 'no run folder');
    } finally {
        rmSync(box.base, { recursive: true, force: true });
    }
});

test('every label of the fixture corpus has the gold of the design table', () => {
    const table: Readonly<Record<string, string>> = { 'true-close': 'accepted', 'true-add': 'accepted', 'false-close': 'rejected', 'duplicate-add': 'rejected', 'add-without-evidence': 'asked', 'decision-without-why': 'asked' };
    for (const line of linesOf(CORPUS)) {
        const row = JSON.parse(line) as { id: string; label: string; gold: string };
        assert.equal(row.gold, table[row.label], row.id);
    }
});
