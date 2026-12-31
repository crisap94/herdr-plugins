import type { Count, Duration, Fact, FactId, Instant, Text, Unknown } from '@stateforge-labs/session-ledger';
import type { ScopeId, SessionId, SessionKey } from '#src/recap/domain/ids.ts';
import type { AgentCallerClaim, AgentRequest, AgentResponse } from '#src/wire/agent/contract.ts';

export type CallerRefusal = 'no-pane' | 'not-a-lane' | 'not-followed' | 'session-mismatch' | 'no-session';

export type SessionCheck = 'matched' | 'absent';

export interface AgentCaller {
    readonly kind: 'caller';
    readonly view: ScopeId;
    readonly pane: SessionKey;
    readonly session: SessionId;
    readonly scope: ScopeId;
    readonly key: SessionKey;
    readonly sessionCheck: SessionCheck;
}

export type CallerResolution = AgentCaller | { readonly kind: 'refused'; readonly reason: CallerRefusal } | Unknown;

export interface AgentCallers {
    resolve(claim: AgentCallerClaim): CallerResolution;
}

export type ProposalVerdict = 'accepted' | 'rejected' | 'asked';

export type ProposalCloseWhy = 'done' | 'answered' | 'wrong' | 'superseded';

export type ProposalSection = 'needs' | 'decisions' | 'next' | 'now' | 'links' | 'done';

export type ProposalDraft =
    | { readonly kind: 'close'; readonly fact: Text; readonly why: ProposalCloseWhy; readonly argument: Text; readonly replyTo: Text | null }
    | { readonly kind: 'add'; readonly section: ProposalSection; readonly text: Text; readonly why: Text | null; readonly argument: Text; readonly replyTo: Text | null };

export type ProposalRefusal =
    | 'no-session'
    | 'unknown-fact'
    | 'fact-closed'
    | 'task-ambiguous'
    | 'no-task'
    | 'too-many-pending'
    | 'too-many-reviews'
    | 'rounds'
    | 'unknown-reply'
    | 'decision-needs-why'
    | 'no-recap-yet'
    | 'review-off';

export interface ProposalRecord {
    readonly id: Text;
    readonly shortId: Text;
    readonly draft: ProposalDraft;
    readonly round: Count;
    readonly verdict: ProposalVerdict | 'pending';
    readonly reason: Text | null;
    readonly appliedFact: FactId | null;
    readonly createdAt: Instant;
    readonly decidedAt: Instant | null;
}

export type Submitted =
    | { readonly kind: 'decided'; readonly record: ProposalRecord }
    | { readonly kind: 'pending'; readonly record: ProposalRecord }
    | { readonly kind: 'refused'; readonly reason: ProposalRefusal }
    | Unknown;

export interface Proposals {
    submit(caller: AgentCaller, draft: ProposalDraft, wait: Duration): Promise<Submitted>;
    of(caller: AgentCaller): readonly ProposalRecord[];
    decidedSince(caller: AgentCaller, since: Instant): readonly ProposalRecord[];
}

export interface CallerFacts {
    readonly open: readonly Fact[];
    readonly closed: readonly Fact[];
}

export interface AgentLedger {
    factsOf(caller: AgentCaller): CallerFacts | Unknown;
    shortIdOf(caller: AgentCaller, fact: FactId): Text;
    factOf(caller: AgentCaller, shortId: Text): Fact | null;
}

export interface AgentRoute {
    handle(request: AgentRequest): Promise<AgentResponse>;
}
