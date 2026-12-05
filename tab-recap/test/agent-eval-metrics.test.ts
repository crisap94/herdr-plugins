import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countOf, textOf, usdOf } from '@stateforge-labs/session-ledger';
import { uncheckedMilliseconds } from '#src/recap/domain/ids.ts';
import { gainsEnough, pairedGain, recallTally, wilsonLower } from '#src/eval/agent/metrics.ts';
import { configMetrics, meetsBar, winnerOf } from '#src/eval/agent/review-metrics.ts';
import type { ReviewOutcome } from '#src/eval/agent/review-run.ts';
import type { ArmId, Grade, RecallScore } from '#src/eval/agent/recall-types.ts';

const score = (item: string, arm: ArmId, grade: Grade, confidentWrong: 'yes' | 'no' = 'no'): RecallScore => ({ item: textOf(item), arm, repeat: countOf(0), grade, confidentWrong, blind: textOf(`${item}${arm}`) });

interface Made {
    readonly config: string;
    readonly id: string;
    readonly gold: ReviewOutcome['gold'];
    readonly verdict: ReviewOutcome['verdict'];
    readonly cost: number;
    readonly ms: number;
}

const outcome = (made: Made): ReviewOutcome => ({
    config: textOf(made.config), caseId: textOf(made.id), caseLabel: made.gold === 'accepted' ? 'true-add' : 'false-close', gold: made.gold, repeat: countOf(0), verdict: made.verdict, reason: null, retried: 'no', costUsd: usdOf(made.cost), tookMs: uncheckedMilliseconds(made.ms),
});

interface Shape {
    readonly accepted: number;
    readonly right: number;
    readonly missed: number;
    readonly cost: number;
    readonly ms: number;
}

const many = (config: string, shape: Shape): ReviewOutcome[] => {
    const { cost, ms } = shape;
    return [
        ...Array.from({ length: shape.right }, (_, at) => outcome({ config, id: `r${at}`, gold: 'accepted', verdict: 'accepted', cost, ms })),
        ...Array.from({ length: shape.accepted - shape.right }, (_, at) => outcome({ config, id: `w${at}`, gold: 'rejected', verdict: 'accepted', cost, ms })),
        ...Array.from({ length: shape.missed }, (_, at) => outcome({ config, id: `m${at}`, gold: 'accepted', verdict: 'asked', cost, ms })),
    ];
};

test('the Wilson lower bound is the textbook value, and none for no trials', () => {
    assert.equal(Number(wilsonLower(countOf(40), countOf(40))?.toFixed(4)), 0.9124);
    assert.equal(Number(wilsonLower(countOf(0), countOf(10))?.toFixed(4)), 0);
    assert.equal(Number(wilsonLower(countOf(8), countOf(10))?.toFixed(4)), 0.4902);
    assert.equal(wilsonLower(countOf(0), countOf(0)), null);
});

test('the paired gain is the mean of the per-item differences, with a seeded bootstrap interval that holds the mean and repeats', () => {
    const scores = [
        ...['i1', 'i2', 'i3', 'i4'].flatMap((item) => [score(item, 'B', 'none'), score(item, 'C', 'full')]),
        score('i5', 'B', 'half'), score('i5', 'C', 'half'),
    ];
    const seed = countOf(11);
    const first = pairedGain(scores, 'C', 'B', seed);
    assert.ok(first !== null);
    assert.equal(first.items, 5);
    assert.equal(first.mean.gain, 0.8);
    assert.equal(first.mean.loss, 0);
    assert.ok(first.low.gain <= first.mean.gain && first.mean.gain <= first.high.gain);
    assert.ok(first.low.gain > 0, 'four of five items gain a full point: the interval stays above zero');
    assert.deepEqual(pairedGain(scores, 'C', 'B', seed), first, 'the same seed gives the same interval');
    assert.equal(gainsEnough(first), 'yes');
    assert.equal(pairedGain(scores, 'C', 'A', seed), null, 'no item has both arms');
});

test('a loss is a positive loss and no gain; a gain under the bar or an interval that reaches zero does not turn tools on', () => {
    const lose = [score('i1', 'B', 'full'), score('i1', 'C', 'none'), score('i2', 'B', 'full'), score('i2', 'C', 'full')];
    const loss = pairedGain(lose, 'C', 'B', countOf(3));
    assert.ok(loss !== null);
    assert.deepEqual([loss.mean.gain, loss.mean.loss], [0, 0.5]);
    assert.equal(gainsEnough(loss), 'no');
    const noisy = [score('i1', 'B', 'none'), score('i1', 'C', 'full'), score('i2', 'B', 'full'), score('i2', 'C', 'full'), score('i3', 'B', 'full'), score('i3', 'C', 'full'), score('i4', 'B', 'full'), score('i4', 'C', 'full'), score('i5', 'B', 'full'), score('i5', 'C', 'full')];
    const small = pairedGain(noisy, 'C', 'B', countOf(3));
    assert.ok(small !== null);
    assert.equal(small.mean.gain, 0.2);
    assert.equal(gainsEnough(small), 'no', 'the mean reaches the bar but the interval holds zero');
});

test('the per-arm rates count a confident wrong answer only when the grade is none', () => {
    const tally = recallTally([score('i1', 'A', 'abstain'), score('i2', 'A', 'none', 'yes'), score('i1', 'B', 'full'), score('i2', 'B', 'half')], countOf(1));
    const [a, b, c] = tally.arms;
    assert.deepEqual([a?.mean, a?.confidentWrong, a?.abstained], [0, 0.5, 0.5]);
    assert.deepEqual([b?.mean, b?.confidentWrong], [0.75, 0]);
    assert.deepEqual([c?.answers, c?.mean], [0, null]);
});

test('the winner is the cheapest config over the bar; the bar needs both the precision bound and the recall', () => {
    const all = [
        ...many('dear', { accepted: 40, right: 40, missed: 0, cost: 0.05, ms: 90 }), ...many('cheap', { accepted: 40, right: 40, missed: 0, cost: 0.01, ms: 300 }), ...many('cheaper-slow', { accepted: 40, right: 40, missed: 0, cost: 0.01, ms: 500 }),
        ...many('sloppy', { accepted: 50, right: 40, missed: 0, cost: 0.001, ms: 50 }), ...many('shy', { accepted: 40, right: 40, missed: 70, cost: 0.0001, ms: 10 }),
    ];
    const metrics = ['dear', 'cheap', 'cheaper-slow', 'sloppy', 'shy'].map((name) => configMetrics(textOf(name), all));
    assert.deepEqual(metrics.map((each) => meetsBar(each)), ['yes', 'yes', 'yes', 'no', 'no']);
    const shy = metrics[4];
    assert.ok(shy !== undefined);
    assert.equal(Number(shy.recall?.toFixed(4)), 0.3636, 'the Wilson bound is fine and the recall is below 0.6');
    assert.equal(winnerOf(metrics)?.config, 'cheap', 'equal mean cost: the faster median wins');
    assert.equal(winnerOf(metrics.filter((each) => each.config === 'sloppy' || each.config === 'shy')), null);
});
