import type { Fact, Instant, Text, Unknown } from '@stateforge-labs/session-ledger';
import type { ScopeId, SessionId, SessionKey } from '#src/recap/domain/ids.ts';
import type { AgentCaller } from '#src/ports/agent-tools.ts';

export type FeedRestoreState = 'pending' | 'done';

export interface FeedCursor {
    readonly since: Instant;
    readonly restore: FeedRestoreState;
}

export interface FeedCursors {
    read(session: SessionId): FeedCursor | null;
    write(session: SessionId, cursor: FeedCursor, at: Instant): void;
    forgetBefore(at: Instant): void;
}

export interface FeedFacts {
    of(caller: AgentCaller): readonly Fact[] | Unknown;
}

export interface FeedRestore {
    restored(caller: AgentCaller): Text;
}

export interface PaneScopes {
    before(view: ScopeId, pane: SessionKey, scope: ScopeId): readonly ScopeId[];
}
