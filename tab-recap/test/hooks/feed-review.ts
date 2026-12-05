import { countOf, duration, instant, must, textOf, type Clock, type Fact, type Instant, type Text } from '@stateforge-labs/session-ledger';
import { fakeOutput } from '@stateforge-labs/harness-adapters/testing';
import { ReviewedProposals } from '#src/adapters/agent/proposals.ts';
import { StoreCallerSource } from '#src/adapters/agent/caller-source.ts';
import { HarnessReviewer } from '#src/adapters/job/proposal-reviewer.ts';
import type { Store } from '#src/adapters/db/database.ts';
import type { AgentCaller, ProposalDraft, Submitted } from '#src/ports/agent-tools.ts';
import type { Reviewers } from '#src/ports/proposal-review.ts';
import type { Evidence } from '#src/recap/application/proposal-review-input.ts';
import { ProposalReview } from '#src/recap/application/proposal-review.ts';
import { parseSessionId, type ScopeId, type SessionKey } from '#src/recap/domain/ids.ts';
import type { FollowedSession } from '#src/recap/domain/lane.ts';
import { shortIdsOf } from '#src/recap/domain/short-ids.ts';
import { AGENT_LIMITS } from '#src/wire/agent/contract.ts';
import { choice, fakeRuntime, libraryHarness } from '#test/fakes/harness-runtime.ts';
import { ManualTime } from '#test/support/manual-time.ts';

export interface Reviewed {
    shortOf(session: string, fact: Fact): Text;
    propose(session: string, draft: ProposalDraft): Promise<Submitted>;
}

export interface ReviewPlace {
    readonly store: Store;
    readonly clock: Clock;
    readonly view: ScopeId;
    readonly pane: SessionKey;
    readonly laneOf: (session: string) => FollowedSession;
    readonly factsOf: (session: string) => readonly Fact[];
}

export interface RealReview {
    readonly proposals: ReviewedProposals;
    readonly reviewed: Reviewed;
}

const LIMITS = { pendingPerSession: countOf(AGENT_LIMITS.pendingPerSession), roundsPerProposal: countOf(AGENT_LIMITS.roundsPerProposal), reviewsPerHour: countOf(AGENT_LIMITS.reviewsPerHour), argumentChars: countOf(AGENT_LIMITS.argumentChars) };

export function realReview(place: ReviewPlace, said: readonly string[]): RealReview {
    const { store, clock } = place;
    const reviewer = new HarnessReviewer(libraryHarness(fakeRuntime({ scripts: { codex: said.map((text) => fakeOutput({ text })) } }), 'codex', 1_000), choice('gpt-test', 'medium'));
    const now = (): Instant => instant(clock.now());
    const reviewers = (): Reviewers => reviewer;
    const source = new StoreCallerSource({ records: store.records, ledger: store.ledger, now });
    const review = new ProposalReview({
        rows: store.proposals, source, reviewer: reviewers, recent: (): Promise<Evidence> => Promise.resolve({ kind: 'turns', entries: [] }), stories: store.stories, additions: store.additions,
        republish: (): void => undefined, now, language: (): Text => textOf('en'), zone: (): Text => textOf('UTC'), log: (): void => undefined,
    });
    const proposals = new ReviewedProposals({ rows: store.proposals, source, limits: LIMITS, now, review, reviewer: reviewers, timers: new ManualTime(now()).timers });
    const callerOf = (session: string): AgentCaller => {
        const target = store.scopes.targetOf(place.view, place.laneOf(session));
        return { kind: 'caller', view: place.view, pane: place.pane, session: must(parseSessionId(session)), scope: target.scope, key: target.key, sessionCheck: 'matched' };
    };
    const reviewed: Reviewed = {
        shortOf: (session, fact): Text => shortIdsOf(place.factsOf(session).map((one) => one.id), countOf(AGENT_LIMITS.shortIdHex)).of(fact.id),
        propose: (session, draft): Promise<Submitted> => proposals.submit(callerOf(session), draft, duration(AGENT_LIMITS.verdictWaitMs)),
    };
    return { proposals, reviewed };
}
