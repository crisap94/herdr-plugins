import { must, parseSessionKey, type Count, type Text } from '@stateforge-labs/session-ledger';
import { parseTabId, type HarnessKind, type ScopeId, type SessionId, type SessionKey } from '#src/recap/domain/ids.ts';
import type { FollowedSession } from '#src/recap/domain/lane.ts';
import type { Presence } from '#src/recap/domain/presence.ts';

export type SessionScopes = 'on' | 'off';

export const SESSION_SCOPES_DEFAULT: SessionScopes = 'off';

export const sessionScopesOf = (setting: Text | undefined): SessionScopes => (setting?.trim().toLowerCase() === 'on' ? 'on' : SESSION_SCOPES_DEFAULT);

export type BookState = 'active' | 'inert';

export type ScopeKind = 'session' | 'view';

export interface ScopeTarget {
    readonly scope: ScopeId;
    readonly key: SessionKey;
}

export interface ViewPane {
    readonly view: ScopeId;
    readonly pane: SessionKey;
}

export type ScopePair = ScopeTarget & ViewPane;

export interface ViewScope extends ScopePair {
    readonly rank: Count;
}

export interface Attached {
    readonly attached: readonly ScopePair[];
    readonly detached: readonly ScopePair[];
}

export type AttachListener = (view: ScopeId) => void;

export interface ScopeBook {
    active(): BookState;
    enable(): void;
    targetOf(view: ScopeId, lane: FollowedSession): ScopeTarget;
    attach(view: ScopeId, lanes: readonly FollowedSession[]): Attached;
    synced(view: ScopeId): Presence;
    viewsOf(scope: ScopeId): readonly ViewPane[];
    scopesOf(view: ScopeId): readonly ViewScope[];
    pinOf(scope: ScopeId): ViewPane | null;
    onAttach(listener: AttachListener): void;
}

const SESSION_PREFIX = 'ss:';

export const sessionScopeOf = (agent: HarnessKind, session: SessionId): ScopeId => must(parseTabId(`${SESSION_PREFIX}${agent}:${session}`));

export const sessionKeyOfId = (session: SessionId): SessionKey => must(parseSessionKey(session));

export const scopeKindOf = (scope: ScopeId): ScopeKind => (scope.startsWith(SESSION_PREFIX) ? 'session' : 'view');
