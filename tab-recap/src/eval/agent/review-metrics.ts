import { countOf, parseProbability, textOf, usdOf, type Count, type Milliseconds, type Probability, type Text, type Usd } from '@stateforge-labs/session-ledger';
import { present, quantileMs, type Flag } from '#src/experiment/stats.ts';
import { ratioOf, wilsonLower } from './metrics.ts';
import { REVIEW_LABELS, type ReviewLabel } from './review-corpus.ts';
import type { ReviewOutcome } from './review-run.ts';

export const PRECISION_BAR = 0.9;
export const RECALL_BAR = 0.6;
const EPSILON = 1e-9;

export interface LabelRate {
    readonly label: ReviewLabel;
    readonly cases: Count;
    readonly rejected: Probability | null;
    readonly asked: Probability | null;
}

export interface ConfigMetrics {
    readonly config: Text;
    readonly cases: Count;
    readonly acceptedByModel: Count;
    readonly acceptedRight: Count;
    readonly goldAccepted: Count;
    readonly precision: Probability | null;
    readonly precisionLow: Probability | null;
    readonly recall: Probability | null;
    readonly askedRate: Probability | null;
    readonly unreadable: Count;
    readonly retries: Count;
    readonly costUsd: Usd;
    readonly meanCostUsd: Usd | null;
    readonly medianMs: Milliseconds | null;
    readonly slowMs: Milliseconds | null;
    readonly byLabel: readonly LabelRate[];
}

function labelRate(outcomes: readonly ReviewOutcome[], label: ReviewLabel): LabelRate {
    const own = outcomes.filter((outcome) => outcome.caseLabel === label);
    const cases = countOf(own.length);
    return { label, cases, rejected: ratioOf(countOf(own.filter((each) => each.verdict === 'rejected').length), cases), asked: ratioOf(countOf(own.filter((each) => each.verdict === 'asked').length), cases) };
}

export function configMetrics(config: Text, outcomes: readonly ReviewOutcome[]): ConfigMetrics {
    const own = outcomes.filter((outcome) => outcome.config === config);
    const cases = countOf(own.length);
    const acceptedByModel = countOf(own.filter((each) => each.verdict === 'accepted').length);
    const acceptedRight = countOf(own.filter((each) => each.verdict === 'accepted' && each.gold === 'accepted').length);
    const goldAccepted = countOf(own.filter((each) => each.gold === 'accepted').length);
    const spent = usdOf(own.reduce((sum, each) => sum + each.costUsd, 0));
    const times = own.map((each) => each.tookMs);
    return {
        config, cases, acceptedByModel, acceptedRight, goldAccepted,
        precision: ratioOf(acceptedRight, acceptedByModel), precisionLow: wilsonLower(acceptedRight, acceptedByModel), recall: ratioOf(acceptedRight, goldAccepted),
        askedRate: ratioOf(countOf(own.filter((each) => each.verdict === 'asked').length), cases), unreadable: countOf(own.filter((each) => each.verdict === null).length),
        retries: countOf(own.filter((each) => each.retried === 'yes').length), costUsd: spent, meanCostUsd: own.length === 0 ? null : usdOf(spent / own.length),
        medianMs: quantileMs(times, present(parseProbability(0.5))), slowMs: quantileMs(times, present(parseProbability(0.95))),
        byLabel: REVIEW_LABELS.map((label) => labelRate(own, label)),
    };
}

export function meetsBar(metrics: ConfigMetrics): Flag {
    return metrics.precisionLow !== null && metrics.recall !== null && metrics.precisionLow >= PRECISION_BAR - EPSILON && metrics.recall >= RECALL_BAR - EPSILON ? 'yes' : 'no';
}

const rankOf = (metrics: ConfigMetrics): Text => textOf(`${[metrics.meanCostUsd ?? 0, metrics.medianMs ?? 0].map((value) => value.toFixed(9).padStart(20, '0')).join('|')}|${metrics.config}`);

export function winnerOf(all: readonly ConfigMetrics[]): ConfigMetrics | null {
    const passing = all.filter((metrics) => meetsBar(metrics) === 'yes');
    return passing.reduce<ConfigMetrics | null>((best, each) => (best === null || rankOf(each) < rankOf(best) ? each : best), null);
}

export const configsOf = (outcomes: readonly ReviewOutcome[]): readonly Text[] => [...new Set(outcomes.map((outcome) => outcome.config))];
