import { isUnknownRead, type GuardedLedger, type GuardedRecapRecords } from '#src/ports/guarded-reads.ts';
import { failureCauseOf, parseThrown } from '@stateforge-labs/session-ledger';
import type { ClosedLaneIdentity } from '#src/recap/domain/closures.ts';
import type { Fact, TaskId } from '@stateforge-labs/session-ledger';
import type { HandoffOutcome } from '#src/recap/domain/handoff-outcome.ts';
import type { FollowedSession } from '#src/recap/domain/lane.ts';
import type { SessionKey, ScopeId } from '#src/recap/domain/ids.ts';
import { HANDOFF_CLOSED_WINDOW_MS } from '@stateforge-labs/session-ledger';
import { resolveClosedLane } from './closed-lane-source.ts';
import type { ClosedSourceDeps } from './closed-lane-source.ts';
import type { ClosedView } from './closed-view.ts';
import { type Unknown } from '@stateforge-labs/session-ledger';
import { saying } from '#src/recap/domain/saying.ts';
import { instant, type Instant } from '@stateforge-labs/session-ledger';
import { textOf, type Text } from '@stateforge-labs/session-ledger';

export interface SourceRequest {
    readonly tab: ScopeId;
    readonly pane: SessionKey;
}

export type SourceLane = Pick<FollowedSession, 'pane' | 'tab'>;

export interface SourceDeps {
    readonly lanes: readonly SourceLane[];
    readonly records: Pick<GuardedRecapRecords, 'readRecap'>;
    readonly ledger: Pick<GuardedLedger, 'openOf' | 'recentlyClosed'>;
    readonly now: Instant;
}

interface FoundFacts {
    readonly kind: 'found';
    readonly task: TaskId;
    readonly facts: readonly Fact[];
}

export interface LiveFound extends FoundFacts {
    readonly source: 'live';
}

export interface ClosedFound extends FoundFacts {
    readonly source: 'closed';
    readonly identity: ClosedLaneIdentity;
    readonly view: ClosedView;
}

export type FoundSource = LiveFound | ClosedFound;

export type UnfoundSource =
    | { readonly kind: 'unlisted' }
    | { readonly kind: 'source-unavailable' }
    | { readonly kind: 'task-ambiguous' }
    | { readonly kind: 'unknown'; readonly why: Text };

export type SourceResolution = FoundSource | UnfoundSource;

export type UnfoundOutcome = Extract<HandoffOutcome, { readonly kind: 'refused' | 'failed' }>;

export function unfoundOutcome(found: UnfoundSource): UnfoundOutcome {
    switch (found.kind) {
        case 'unlisted':
            return { kind: 'refused', reason: 'ledger-empty' };
        case 'task-ambiguous':
            return { kind: 'refused', reason: 'task-ambiguous' };
        case 'source-unavailable':
            return { kind: 'refused', reason: 'source-unavailable' };
        case 'unknown':
            return { kind: 'failed', reason: 'source-unreadable' };
        default: {
            const exhaustive: never = found;
            return exhaustive;
        }
    }
}

export interface SourceInputs {
    readonly live: { readonly request: SourceRequest; readonly deps: SourceDeps };
    readonly closed: { readonly request: ClosedLaneIdentity; readonly deps: ClosedSourceDeps };
}

export type SourceKind = keyof SourceInputs;

export type SourceResolver<K extends SourceKind> = (source: SourceInputs[K]['request'], deps: SourceInputs[K]['deps']) => SourceResolution;

export type LaneListing = 'listed' | 'unlisted';

export function listingOf(lanes: readonly SourceLane[], source: SourceRequest): LaneListing {
    return lanes.some((lane) => lane.pane === source.pane && lane.tab === source.tab) ? 'listed' : 'unlisted';
}

const unknownOf = (read: Unknown): SourceResolution => ({ kind: 'unknown', why: textOf(read.why.why === 'unreadable' ? read.why.detail : saying(read.why)) });

const liveResolver: SourceResolver<'live'> = (source, deps): SourceResolution => {
    if (listingOf(deps.lanes, source) === 'unlisted') {
        return { kind: 'source-unavailable' };
    }
    try {
        const recap = deps.records.readRecap(source.tab);
        if (isUnknownRead(recap)) {
            return unknownOf(recap);
        }
        const listing = (recap?.tasks ?? []).filter((task) => task.sessions.includes(source.pane));
        if (listing.length > 1) {
            return { kind: 'task-ambiguous' };
        }
        const [only] = listing;
        if (only === undefined) {
            return { kind: 'unlisted' };
        }
        const task: TaskId = { scope: source.tab, key: only.id };
        const open = deps.ledger.openOf(task);
        if (isUnknownRead(open)) {
            return unknownOf(open);
        }
        const closed = deps.ledger.recentlyClosed(task, instant(deps.now - HANDOFF_CLOSED_WINDOW_MS));
        if (isUnknownRead(closed)) {
            return unknownOf(closed);
        }
        return { kind: 'found', source: 'live', task, facts: [...open, ...closed] };
    } catch (error) {
        return { kind: 'unknown', why: textOf(failureCauseOf(parseThrown(error))) };
    }
};

const closedResolver: SourceResolver<'closed'> = (identity, deps): SourceResolution => {
    const resolution = resolveClosedLane(identity, deps);
    switch (resolution.kind) {
        case 'found':
            return { kind: 'found', source: 'closed', identity, task: resolution.task, facts: resolution.facts, view: resolution.view };
        case 'unknown':
            return unknownOf(resolution);
        default:
            return { kind: 'source-unavailable' };
    }
};

export const SOURCE_RESOLVERS: { readonly [K in SourceKind]: SourceResolver<K> } = {
    live: liveResolver,
    closed: closedResolver,
};

export function resolveSource<K extends SourceKind>(kind: K, source: SourceInputs[K]['request'], deps: SourceInputs[K]['deps']): SourceResolution {
    return SOURCE_RESOLVERS[kind](source, deps);
}
