import { countOf, isUnknown, must, parseMilliseconds, textOf, usdOf, type Clock, type Count, type Effort, type Milliseconds, type Text, type Usd } from '@stateforge-labs/session-ledger';
import { pooledBy } from '#src/experiment/pool.ts';
import type { Flag } from '#src/experiment/stats.ts';
import type { ProposalVerdict } from '#src/ports/agent-tools.ts';
import type { Reviewers } from '#src/ports/proposal-review.ts';
import { readAnswer, repairDocument, type Reading } from '#src/recap/application/proposal-review-answer.ts';
import { reviewInput } from '#src/recap/application/proposal-review-input.ts';
import { decisionRefusal, type Refusal } from '#src/recap/domain/proposal.ts';
import type { ReviewCase, ReviewLabel } from './review-corpus.ts';

export interface ReviewConfig {
    readonly label: Text;
    readonly model: Text;
    readonly effort: Effort;
}

export interface Reviewing {
    readonly config: ReviewConfig;
    readonly reviewer: Reviewers;
}

export interface ReviewOutcome {
    readonly config: Text;
    readonly caseId: Text;
    readonly caseLabel: ReviewLabel;
    readonly gold: ProposalVerdict;
    readonly repeat: Count;
    readonly verdict: ProposalVerdict | null;
    readonly reason: Text | null;
    readonly retried: Flag;
    readonly costUsd: Usd;
    readonly tookMs: Milliseconds;
}

interface Asked {
    readonly reading: Reading | null;
    readonly costUsd: Usd;
    readonly retried: Flag;
}

async function asked(reviewer: Reviewers, document: Text): Promise<Asked> {
    const first = await reviewer.review(document);
    if (isUnknown(first)) return { reading: null, costUsd: usdOf(0), retried: 'no' };
    const reading = readAnswer(first.text);
    if (reading.kind === 'read') return { reading, costUsd: first.costUsd, retried: 'no' };
    const second = await reviewer.review(repairDocument(document, first.text, reading.why));
    return isUnknown(second) ? { reading: null, costUsd: first.costUsd, retried: 'yes' } : { reading: readAnswer(second.text), costUsd: usdOf(first.costUsd + second.costUsd), retried: 'yes' };
}

const refusedBeforeReview = (kase: ReviewCase): Refusal | null => {
    const { change } = kase.material;
    return change.kind === 'add' ? decisionRefusal(change.section, change.why) : null;
};

export async function reviewCase(reviewing: Reviewing, kase: ReviewCase, repeat: Count, clock: Clock): Promise<ReviewOutcome> {
    const began = clock.now();
    const refused = refusedBeforeReview(kase);
    if (refused !== null) {
        return {
            config: reviewing.config.label, caseId: kase.id, caseLabel: kase.label, gold: kase.gold, repeat, verdict: 'rejected', reason: textOf(`refused before review: ${refused}`),
            retried: 'no', costUsd: usdOf(0), tookMs: must(parseMilliseconds(0)),
        };
    }
    const done = await asked(reviewing.reviewer, reviewInput(kase.material));
    const read = done.reading?.kind === 'read' ? done.reading : null;
    return {
        config: reviewing.config.label, caseId: kase.id, caseLabel: kase.label, gold: kase.gold, repeat, verdict: read?.verdict ?? null, reason: read?.reason ?? null,
        retried: done.retried, costUsd: done.costUsd, tookMs: must(parseMilliseconds(Math.max(0, clock.now() - began))),
    };
}

export interface ReviewPlan {
    readonly configs: readonly Reviewing[];
    readonly cases: readonly ReviewCase[];
    readonly repeats: Count;
    readonly slots: Count;
}

interface Job {
    readonly reviewing: Reviewing;
    readonly kase: ReviewCase;
    readonly repeat: Count;
}

export async function runReview(plan: ReviewPlan, clock: Clock, onOutcome: (outcome: ReviewOutcome) => void): Promise<readonly ReviewOutcome[]> {
    const { configs, cases, repeats, slots } = plan;
    const jobs: Job[] = configs.flatMap((reviewing) => cases.flatMap((kase) => Array.from({ length: repeats }, (_, at) => ({ reviewing, kase, repeat: countOf(at) }))));
    return pooledBy(jobs, slots, async (job) => {
        const outcome = await reviewCase(job.reviewing, job.kase, job.repeat, clock);
        onOutcome(outcome);
        return outcome;
    });
}

export const labelOf = (model: Text, effort: Effort): Text => textOf(`${model}:${effort}`);
