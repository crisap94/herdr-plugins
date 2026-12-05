import { duration, textOf, unknown, usdOf, type Duration, type Instant } from '@stateforge-labs/session-ledger';
import type { AgentCaller, ProposalDraft, ProposalRecord, Proposals, Submitted } from '#src/ports/agent-tools.ts';
import type { ProposalRow, ProposalRows } from '#src/ports/proposal-rows.ts';
import type { Reviewers } from '#src/ports/proposal-review.ts';
import type { Cancel, Timers } from '#src/ports/timers.ts';
import type { ScopeId } from '#src/recap/domain/ids.ts';
import type { ProposalLimits } from '#src/recap/domain/proposal.ts';
import { payloadOf } from '#src/recap/application/proposal-payload.ts';
import { prepare, type PrepareDeps } from '#src/recap/application/proposal-prepare.ts';
import type { ProposalReview } from '#src/recap/application/proposal-review.ts';
import { proposalShortOf } from '#src/recap/application/proposal-shorts.ts';

export interface ProposalsDeps extends PrepareDeps {
    readonly rows: ProposalRows;
    readonly review: Pick<ProposalReview, 'review'>;
    readonly reviewer: () => Reviewers | null;
    readonly limits: ProposalLimits;
    readonly timers: Timers;
}

const PROTECTED_REASON = textOf('the goal and the rules of a task are changed by the operator, not by proposals');

const NO_REVIEWER = textOf('no model is set for the proposal review (TAB_RECAP_REVIEW_BY)');

const LOST = textOf('the review could not be completed: propose again');

type Drafted = ProposalDraft | null;

function draftOf(rows: readonly ProposalRow[], row: ProposalRow): Drafted {
    const payload = payloadOf(row.payload);
    const parent = rows.find((each) => each.id === row.parent);
    const replyTo = parent === undefined ? null : proposalShortOf(rows, parent);
    if (payload === null) {
        return null;
    }
    return payload.kind === 'close'
        ? { kind: 'close', fact: payload.fact, why: payload.why, argument: row.argument, replyTo }
        : { kind: 'add', section: payload.section, text: payload.text, why: payload.why, argument: row.argument, replyTo };
}

function recordsOf(rows: readonly ProposalRow[]): readonly ProposalRecord[] {
    return rows.flatMap((row): ProposalRecord[] => {
        const draft = draftOf(rows, row);
        return draft === null ? [] : [{ id: row.id, shortId: proposalShortOf(rows, row), draft, round: row.round, verdict: row.verdict, reason: row.reason, appliedFact: row.applied, createdAt: row.at, decidedAt: row.decidedAt }];
    });
}

export class ReviewedProposals implements Proposals {
    private readonly deps: ProposalsDeps;
    private readonly lanes = new Map<ScopeId, Promise<void>>();

    constructor(deps: ProposalsDeps) {
        this.deps = deps;
    }

    async submit(caller: AgentCaller, draft: ProposalDraft, wait: Duration): Promise<Submitted> {
        if (caller.sessionCheck === 'absent') {
            return { kind: 'refused', reason: 'no-session' };
        }
        if (this.deps.reviewer() === null) {
            return unknown({ why: 'not-found', what: NO_REVIEWER });
        }
        const prepared = prepare(this.deps, caller, draft);
        if (prepared.kind === 'refused' || prepared.kind === 'unknown') {
            return prepared;
        }
        const row = this.deps.rows.open(prepared.proposal);
        if (prepared.kind === 'protected') {
            this.deps.rows.decide(row.id, { verdict: 'rejected', reason: PROTECTED_REASON, applied: null, backend: null, costUsd: usdOf(0), took: duration(0), retried: 'first-try', at: this.deps.now() });
        } else {
            await this.waited(this.enqueue(row), wait);
        }
        return this.answer(caller, row);
    }

    of(caller: AgentCaller): readonly ProposalRecord[] {
        return recordsOf(this.deps.rows.ofSession(caller.scope, caller.session));
    }

    decidedSince(caller: AgentCaller, since: Instant): readonly ProposalRecord[] {
        return this.of(caller).filter((record) => record.verdict !== 'pending' && record.decidedAt !== null && record.decidedAt > since);
    }

    private answer(caller: AgentCaller, row: ProposalRow): Submitted {
        const record = this.of(caller).find((each) => each.id === row.id);
        if (record === undefined) {
            return unknown({ why: 'not-found', what: LOST });
        }
        return { kind: record.verdict === 'pending' ? 'pending' : 'decided', record };
    }

    private enqueue(row: ProposalRow): Promise<void> {
        const before = this.lanes.get(row.scope) ?? Promise.resolve();
        const run = before.then(() => this.deps.review.review(row));
        this.lanes.set(row.scope, run);
        void run.finally(() => { if (this.lanes.get(row.scope) === run) { this.lanes.delete(row.scope); } });
        return run;
    }

    private async waited(done: Promise<void>, wait: Duration): Promise<void> {
        const cancels: Cancel[] = [];
        const timeout = new Promise<void>((resolve) => { cancels.push(this.deps.timers.after(wait, resolve)); });
        await Promise.race([done, timeout]);
        cancels.forEach((cancel) => { cancel(); });
    }
}
