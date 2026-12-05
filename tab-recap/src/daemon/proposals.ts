import { countOf, instant, textOf, type Clock, type Instant, type Text } from '@stateforge-labs/session-ledger';
import type { Store } from '#src/adapters/db/database.ts';
import { ReviewedProposals } from '#src/adapters/agent/proposals.ts';
import { StoreCallerSource } from '#src/adapters/agent/caller-source.ts';
import type { Proposals } from '#src/ports/agent-tools.ts';
import type { Reviewers } from '#src/ports/proposal-review.ts';
import type { Timers } from '#src/ports/timers.ts';
import type { Evidence } from '#src/recap/application/proposal-review-input.ts';
import { ProposalReview, type ReviewDeps } from '#src/recap/application/proposal-review.ts';
import type { LaneRecent } from '#src/recap/application/lane-recent.ts';
import type { Board } from '#src/recap/domain/board.ts';
import type { ScopeId } from '#src/recap/domain/ids.ts';
import type { Presence } from '#src/recap/domain/presence.ts';
import { loadSettings } from './config.ts';
import { AGENT_LIMITS } from '#src/wire/agent/contract.ts';

export interface ProposalParts {
    readonly store: Store;
    readonly reviewer: () => Reviewers | null;
    readonly board: () => Board;
    readonly recent: Pick<LaneRecent, 'ofSession'>;
    readonly clock: Clock;
    readonly timers: Timers;
    readonly republish: (scope: ScopeId) => void;
    readonly on: () => Presence;
    readonly log: (line: Text) => void;
}

export function evidenceFrom(board: () => Board, recent: Pick<LaneRecent, 'ofSession'>): ReviewDeps['recent'] {
    return async (pane, session): Promise<Evidence> => {
        const lane = board().lanes.get(pane);
        const entries = lane === undefined ? null : await recent.ofSession(lane, session);
        return entries === null ? { kind: 'unreachable' } : { kind: 'turns', entries };
    };
}

export function wireProposals(parts: ProposalParts): Proposals | null {
    if (parts.on() !== 'present') {
        return null;
    }
    const { store, clock } = parts;
    const now = (): Instant => instant(clock.now());
    const source = new StoreCallerSource({ records: store.records, ledger: store.ledger, now });
    const recent = evidenceFrom(parts.board, parts.recent);
    const review = new ProposalReview({
        rows: store.proposals, source, reviewer: parts.reviewer, recent, stories: store.stories, additions: store.additions, republish: parts.republish, now,
        language: (): Text => loadSettings().recapLanguage, zone: (): Text => textOf(Intl.DateTimeFormat().resolvedOptions().timeZone), log: parts.log,
    });
    store.proposals.pending().forEach((row) => { store.proposals.drop(row.id); });
    return new ReviewedProposals({
        rows: store.proposals, source, limits: { pendingPerSession: countOf(AGENT_LIMITS.pendingPerSession), roundsPerProposal: countOf(AGENT_LIMITS.roundsPerProposal), reviewsPerHour: countOf(AGENT_LIMITS.reviewsPerHour), argumentChars: countOf(AGENT_LIMITS.argumentChars) },
        now, review, reviewer: parts.reviewer, timers: parts.timers,
    });
}
