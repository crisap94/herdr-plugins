import type { Applied, Count, FactId, Instant, Operation, TaskId, Text, Unknown, Usd } from '@stateforge-labs/session-ledger';
import type { Duration } from '@stateforge-labs/session-ledger';
import type { ScopeId, SessionId, SessionKey } from '#src/recap/domain/ids.ts';
import type { AgentCaller, CallerFacts, ProposalVerdict } from './agent-tools.ts';

export type ProposalKind = 'close' | 'add';

export type ProposalStanding = ProposalVerdict | 'pending';

export interface ProposalOrigin {
    readonly scope: ScopeId;
    readonly view: ScopeId;
    readonly session: SessionId;
    readonly pane: SessionKey;
    readonly key: SessionKey;
}

export interface NewProposal extends ProposalOrigin {
    readonly task: Text;
    readonly kind: ProposalKind;
    readonly fact: FactId | null;
    readonly payload: Text;
    readonly argument: Text;
    readonly parent: Text | null;
    readonly round: Count;
    readonly at: Instant;
}

export interface ProposalRow extends NewProposal {
    readonly id: Text;
    readonly verdict: ProposalStanding;
    readonly reason: Text | null;
    readonly applied: FactId | null;
    readonly decidedAt: Instant | null;
}

export interface Decision {
    readonly verdict: ProposalVerdict;
    readonly reason: Text;
    readonly applied: FactId | null;
    readonly backend: Text | null;
    readonly costUsd: Usd;
    readonly took: Duration;
    readonly retried: 'retried' | 'first-try';
    readonly at: Instant;
}

export interface ProposalRows {
    open(proposal: NewProposal): ProposalRow;
    byId(id: Text): ProposalRow | null;
    ofSession(scope: ScopeId, session: SessionId): readonly ProposalRow[];
    pending(): readonly ProposalRow[];
    decide(id: Text, decision: Decision): void;
    settle(id: Text, work: () => Decision): Decision;
    drop(id: Text): void;
}

export interface LedgerAdditions {
    add(task: TaskId, at: Instant, language: Text, op: Extract<Operation, { readonly op: 'add' }>): Applied | Unknown;
}

export interface CallerSource {
    factsOf(caller: AgentCaller): CallerFacts | Unknown;
    tasksOf(caller: AgentCaller): readonly Text[] | null;
    nameOf(caller: AgentCaller, task: Text): Text;
}
