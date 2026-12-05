import { textOf, type Text } from '@stateforge-labs/session-ledger';
import type { Row } from '#src/adapters/transcripts/jsonl.ts';
import { configMetrics, configsOf, meetsBar, PRECISION_BAR, RECALL_BAR, winnerOf, type ConfigMetrics, type LabelRate } from './review-metrics.ts';
import { shareText } from './recall-report.ts';
import type { ReviewOutcome } from './review-run.ts';

export interface ReviewTally {
    readonly configs: readonly ConfigMetrics[];
    readonly winner: ConfigMetrics | null;
}

export function reviewTally(outcomes: readonly ReviewOutcome[]): ReviewTally {
    const configs = configsOf(outcomes).map((config) => configMetrics(config, outcomes));
    return { configs, winner: winnerOf(configs) };
}

const labelRow = (rate: LabelRate): Row => ({ label: rate.label, cases: rate.cases, rejected: rate.rejected, asked: rate.asked });

const configRow = (metrics: ConfigMetrics): Row => ({
    config: metrics.config, cases: metrics.cases, calls: metrics.calls, acceptedByModel: metrics.acceptedByModel, acceptedRight: metrics.acceptedRight, goldAccepted: metrics.goldAccepted,
    precision: metrics.precision, precisionWilsonLow: metrics.precisionLow, recall: metrics.recall, askedRate: metrics.askedRate, repeatAgreement: metrics.repeatAgreement, unreadable: metrics.unreadable, retries: metrics.retries,
    costUsd: metrics.costUsd, meanCostUsd: metrics.meanCostUsd, medianMs: metrics.medianMs, slowMs: metrics.slowMs, meetsBar: meetsBar(metrics), byLabel: metrics.byLabel.map((rate) => labelRow(rate)),
});

export const outcomeRow = (outcome: ReviewOutcome): Row => ({ ...outcome });

export const scoreRow = (outcome: ReviewOutcome): Row => ({
    config: outcome.config, caseId: outcome.caseId, repeat: outcome.repeat, label: outcome.caseLabel, gold: outcome.gold, verdict: outcome.verdict,
    exact: outcome.verdict === outcome.gold ? 'yes' : 'no', acceptedRight: outcome.verdict === 'accepted' && outcome.gold === 'accepted' ? 'yes' : 'no', acceptedWrong: outcome.verdict === 'accepted' && outcome.gold !== 'accepted' ? 'yes' : 'no',
});

export const reviewRow = (tally: ReviewTally): Row => ({
    kind: 'review', precisionBar: PRECISION_BAR, recallBar: RECALL_BAR, winner: tally.winner?.config ?? null, configs: tally.configs.map((metrics) => configRow(metrics)),
});

const configLine = (metrics: ConfigMetrics): Text => textOf(
    `| ${metrics.config} | ${metrics.cases} | ${metrics.calls} | ${shareText(metrics.precision)} | ${shareText(metrics.precisionLow)} | ${shareText(metrics.recall)} | ${shareText(metrics.askedRate)} | ${shareText(metrics.repeatAgreement)} | ${metrics.retries} | ${metrics.unreadable} | ${metrics.costUsd.toFixed(4)} | ${metrics.medianMs ?? 'n/a'} | ${meetsBar(metrics)} |`,
);

const labelLine = (metrics: ConfigMetrics): Text => textOf(`- ${metrics.config}: ${metrics.byLabel.map((rate) => `${rate.label} rejected ${shareText(rate.rejected)}, asked ${shareText(rate.asked)}`).join('; ')}`);

export function reviewMarkdown(tally: ReviewTally): Text {
    return textOf([
        '# Review eval', '',
        '| Config | Cases | Calls | Accept precision | Wilson low | Accept recall | Asked rate | Repeat agreement | Retries | Unreadable | Cost USD | Median ms | Meets bar |', '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
        ...tally.configs.map((metrics) => configLine(metrics)), '',
        'Precision, recall, asked rate and the labels count each case once: its verdict is the verdict of more than half of its repeats. Retries, unreadable, cost and latency count each call.', '',
        'Per label (share rejected, share asked):', ...tally.configs.map((metrics) => labelLine(metrics)), '',
        `Bar: Wilson low of the accept precision at least ${PRECISION_BAR.toFixed(2)} and accept recall at least ${RECALL_BAR.toFixed(2)}.`,
        `Winner (the cheapest config that meets the bar): ${tally.winner?.config ?? 'none'}.`, '',
    ].join('\n'));
}
