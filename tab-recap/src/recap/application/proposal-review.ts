import { duration, isUnknown, must, needsMemoryEvidenceRefusal, parseText, textOf, usdOf, type FactId, type Instant, type Text, type Usd } from '@stateforge-labs/session-ledger';
import type { AgentCaller, CallerFacts, ProposalVerdict } from '#src/ports/agent-tools.ts';
import type { CallerSource, Decision, ProposalRow, ProposalRows } from '#src/ports/proposal-rows.ts';
import type { Reviewers } from '#src/ports/proposal-review.ts';
import type { ScopeId, SessionId, SessionKey } from '#src/recap/domain/ids.ts';
import { applyProposal, type ApplyDeps } from './proposal-apply.ts';
import { shownOf } from './proposal-facts.ts';
import { payloadOf, type Payload } from './proposal-payload.ts';
import { readAnswer, repairDocument, type Reading, type ReadAnswer } from './proposal-review-answer.ts';
import { reviewInput, type Evidence, type ReviewChange, type ReviewMaterial, type ReviewRound } from './proposal-review-input.ts';
import { proposalShortOf } from './proposal-shorts.ts';

export interface ReviewDeps extends ApplyDeps {
    readonly rows: Pick<ProposalRows, 'byId' | 'ofSession' | 'settle' | 'drop'>;
    readonly source: CallerSource;
    readonly reviewer: () => Reviewers | null;
    readonly recent: (pane: SessionKey, session: SessionId) => Promise<Evidence>;
    readonly republish: (scope: ScopeId) => void;
    readonly zone: () => Text;
    readonly log: (line: Text) => void;
}

interface Asked {
    readonly reading: Reading;
    readonly cost: Usd;
    readonly retried: Decision['retried'];
}

interface Verdicted {
    readonly verdict: ProposalVerdict;
    readonly reason: Text;
    readonly applied: FactId | null;
}

interface BuiltDocument {
    readonly text: Text;
    readonly recent: Evidence;
}

interface Recording {
    readonly reading: ReadAnswer;
    readonly asked: Asked;
    readonly reviewer: Reviewers;
    readonly started: Instant;
    readonly recent: Evidence;
}

const LOG_WHERE = 'proposal review';

export const callerOf = (row: ProposalRow): AgentCaller => ({ kind: 'caller', view: row.view, pane: row.pane, session: row.session, scope: row.scope, key: row.key, sessionCheck: 'matched' });

function changeOf(payload: Payload, target: Text): ReviewChange {
    return payload.kind === 'close' ? { kind: 'close', fact: payload.fact, why: payload.why, text: target } : { kind: 'add', section: payload.section, text: payload.text, why: payload.why };
}

function chainOf(all: readonly ProposalRow[], row: ProposalRow): readonly ReviewRound[] {
    const chain: ReviewRound[] = [];
    const byId = new Map(all.map((each) => [each.id, each] as const));
    for (let parent = row.parent === null ? undefined : byId.get(row.parent); parent !== undefined; parent = parent.parent === null ? undefined : byId.get(parent.parent)) {
        if (parent.verdict === 'asked' || parent.verdict === 'rejected') {
            chain.unshift({ round: parent.round, verdict: parent.verdict, argument: parent.argument, reason: parent.reason ?? textOf('') });
        }
    }
    return chain;
}

export class ProposalReview {
    private readonly deps: ReviewDeps;

    constructor(deps: ReviewDeps) {
        this.deps = deps;
    }

    async review(row: ProposalRow): Promise<void> {
        const { deps } = this;
        try {
            const reviewer = deps.reviewer();
            const facts = deps.source.factsOf(callerOf(row));
            if (reviewer === null || isUnknown(facts)) {
                deps.rows.drop(row.id);
                return;
            }
            const started = deps.now();
            const built = await this.document(row, facts);
            const asked = await this.ask(reviewer, built.text);
            if (asked === null || asked.reading.kind === 'unreadable') {
                deps.log(must(parseText(`${LOG_WHERE} ${row.id}: ${reviewer.backend} gave no readable verdict`)));
                deps.rows.drop(row.id);
                return;
            }
            const fresh = deps.source.factsOf(callerOf(row));
            if (isUnknown(fresh)) {
                deps.rows.drop(row.id);
                return;
            }
            this.record(row, fresh, { reading: asked.reading, asked, reviewer, started, recent: built.recent });
        } catch (error) {
            deps.log(must(parseText(`${LOG_WHERE} ${row.id}: ${error instanceof Error ? error.message : String(error)}`)));
            deps.rows.drop(row.id);
        }
    }

    private async ask(reviewer: Reviewers, document: Text): Promise<Asked | null> {
        const first = await reviewer.review(document);
        if (isUnknown(first)) {
            this.deps.log(must(parseText(`${LOG_WHERE}: ${reviewer.backend} gave none`)));
            return null;
        }
        const reading = readAnswer(first.text);
        if (reading.kind === 'read') {
            return { reading, cost: first.costUsd, retried: 'first-try' };
        }
        const second = await reviewer.review(repairDocument(document, first.text, reading.why));
        return isUnknown(second) ? null : { reading: readAnswer(second.text), cost: usdOf(first.costUsd + second.costUsd), retried: 'retried' };
    }

    private verdictOf(row: ProposalRow, facts: CallerFacts, reading: ReadAnswer, recent: Evidence): Verdicted {
        if (reading.verdict !== 'accepted') {
            return { verdict: reading.verdict, reason: reading.reason, applied: null };
        }
        const payload = payloadOf(row.payload);
        if (payload?.kind === 'add' && recent.kind === 'turns') {
            const claim = textOf(`${payload.text}\n${payload.why ?? ''}\n${row.argument}`);
            if (needsMemoryEvidenceRefusal(recent.entries, claim)) {
                return { verdict: 'rejected', reason: textOf('a recalled memory alone is not evidence for a new fact'), applied: null };
            }
        }
        const applying = applyProposal(this.deps, row, facts);
        return applying.kind === 'applied' ? { verdict: 'accepted', reason: reading.reason, applied: applying.fact } : { verdict: 'rejected', reason: applying.reason, applied: null };
    }

    private record(row: ProposalRow, facts: CallerFacts, run: Recording): void {
        const { deps } = this;
        const settled = deps.rows.settle(row.id, (): Decision => {
            const verdict = this.verdictOf(row, facts, run.reading, run.recent);
            const at = deps.now();
            return { ...verdict, backend: run.reviewer.backend, costUsd: run.asked.cost, took: duration(Math.max(0, at - run.started)), retried: run.asked.retried, at };
        });
        if (settled.applied !== null) {
            new Set([row.scope, row.view]).forEach((tab) => { deps.republish(tab); });
        }
    }

    private async document(row: ProposalRow, facts: CallerFacts): Promise<BuiltDocument> {
        const { deps } = this;
        const payload = payloadOf(row.payload);
        if (payload === null) {
            throw new RangeError('the payload of the proposal is not readable');
        }
        const target = facts.open.concat(facts.closed).find((fact) => fact.id === row.fact);
        const all = deps.rows.ofSession(row.scope, row.session);
        const recent = await deps.recent(row.pane, row.session);
        const material: ReviewMaterial = {
            name: deps.source.nameOf(callerOf(row), row.task), language: deps.language(), clock: { now: deps.now(), zone: deps.zone() },
            facts: shownOf(facts).filter((each) => each.fact.task.key === row.task), short: proposalShortOf(all, row), round: row.round, change: changeOf(payload, textOf(target?.text ?? '')), argument: row.argument,
            earlier: chainOf(all, row), recent,
        };
        return { text: reviewInput(material), recent };
    }
}
