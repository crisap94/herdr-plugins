import { textOf, type Probability, type Text } from '@stateforge-labs/session-ledger';
import type { Row } from '#src/adapters/transcripts/jsonl.ts';
import { GAIN_BAR, gainsEnough, type ArmRate, type Paired, type Shift } from './metrics.ts';
import type { RecallRun } from './recall-run.ts';

export const shareText = (share: Probability | null): Text => textOf(share === null ? 'n/a' : share.toFixed(3));

export const shiftText = (shift: Shift): Text => textOf(shift.loss > 0 ? `-${shift.loss.toFixed(3)}` : `+${shift.gain.toFixed(3)}`);

export function pairedText(label: Text, paired: Paired | null): Text {
    if (paired === null) return textOf(`${label}: n/a (no item has both arms)`);
    return textOf(`${label}: ${shiftText(paired.mean)} over ${paired.items} items, 95% CI ${shiftText(paired.low)} to ${shiftText(paired.high)}`);
}

export function pairedRow(paired: Paired | null): Row | null {
    if (paired === null) return null;
    const [mean, low, high] = [paired.mean, paired.low, paired.high].map((shift) => shift.gain - shift.loss);
    return { items: paired.items, mean, low, high };
}

const armRow = (rate: ArmRate): Row => ({ arm: rate.arm, answers: rate.answers, mean: rate.mean, confidentWrong: rate.confidentWrong, abstained: rate.abstained });

const armLine = (rate: ArmRate): Text => textOf(`| ${rate.arm} | ${rate.answers} | ${shareText(rate.mean)} | ${shareText(rate.confidentWrong)} | ${shareText(rate.abstained)} |`);

export function recallRow(run: RecallRun): Row {
    const { tally } = run;
    return {
        kind: 'recall', items: run.items.length, answers: run.answers.length, scores: run.scores.length, arms: tally.arms.map((rate) => armRow(rate)),
        cOverB: pairedRow(tally.cOverB), bOverA: pairedRow(tally.bOverA), gainBar: GAIN_BAR, toolsGain: gainsEnough(tally.cOverB),
    };
}

export function recallMarkdown(run: RecallRun): Text {
    const { tally } = run;
    return textOf([
        '# Recall eval', '',
        `Items: ${run.items.length}. Answers: ${run.answers.length}. Judged: ${run.scores.length}.`, '',
        '| Arm | Answers | Mean score | Confident wrong | Abstained |', '| --- | --- | --- | --- | --- |',
        ...tally.arms.map((rate) => armLine(rate)), '',
        pairedText(textOf('C minus B (tools gain)'), tally.cOverB), '',
        pairedText(textOf('B minus A (restore gain)'), tally.bOverA), '',
        `Tools gain rule (C minus B at least +${GAIN_BAR.toFixed(2)} and the 95% CI above 0): ${gainsEnough(tally.cOverB)}.`, '',
    ].join('\n'));
}
