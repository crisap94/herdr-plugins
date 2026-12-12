import type { AskDraft } from '#src/ports/ask-ledger.ts';
import type { HandoffId, SessionKey, ScopeId } from '#src/recap/domain/ids.ts';
import type { HandoffSource } from '#src/recap/domain/handoff-source.ts';
import type { Origin } from '#src/recap/domain/origin.ts';
import type { Instant, Text } from '@stateforge-labs/session-ledger';

export type Visibility = 'hidden' | 'shown' | 'toggle';

export type RefreshFirst = 'refresh-first' | 'as-is';

export type Withdrawal = 'withdrawn' | 'not-found';

export interface VisibilityAsk {
    readonly target: SessionKey;
    readonly visibility: Visibility;
}

export interface CompactAsk {
    readonly tab: ScopeId;
    readonly pane: SessionKey | null;
    readonly note: Text | null;
    readonly origin?: Origin;
    readonly answer?: Text;
}

export interface HandoffAskRecord {
    readonly id: HandoffId;
    readonly at: Instant;
    readonly tab: ScopeId;
    readonly pane: SessionKey;
    readonly toPane: SessionKey;
    readonly refresh: RefreshFirst;
    readonly note: Text | null;
    readonly source: HandoffSource;
    readonly answer?: Text | null;
}

export interface HandoffAsk {
    readonly tab: ScopeId;
    readonly pane: SessionKey;
    readonly toPane: SessionKey;
    readonly note: Text | null;
    readonly refresh: RefreshFirst;
    readonly source: HandoffSource;
    readonly answer?: Text;
}

export interface HandoffAsker {
    requestHandoff(request: HandoffAsk): HandoffId;
    withdrawHandoff(id: HandoffId): Withdrawal;
}

export interface HandoffAskQueue {
    queueHandoff(ask: AskDraft, request: HandoffAsk): void;
}

export interface RequestPort extends HandoffAsker {
    request(tab: ScopeId): void;
    requestVisibility(request: VisibilityAsk): void;
    requestCompact(request: CompactAsk): void;
    requestCurate(tab: ScopeId): void;
}
