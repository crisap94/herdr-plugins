import { must, parseHarnessKind, parseSessionKey, type Count, type Instant, type SourcePath, type Text } from '@stateforge-labs/session-ledger';
import { parseSessionId, parseTabId, type HarnessKind, type ScopeId, type SessionId, type SessionKey } from '#src/recap/domain/ids.ts';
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

export type BookUse = 'follows' | 'reads';

export interface Adopted {
    readonly origins: ReadonlySet<ScopeId>;
    readonly tasks: ReadonlySet<Text>;
}

export const NONE_ADOPTED: Adopted = { origins: new Set(), tasks: new Set() };

export interface ClosedPair extends ScopePair {
    readonly closedAt: Instant;
}

export interface Restored {
    readonly open: readonly ScopePair[];
    readonly closed: readonly ClosedPair[];
    readonly pins: ReadonlyMap<ScopeId, ViewPane>;
}

export interface CarryFrom {
    readonly scope: ScopeId;
    readonly pane: SessionKey | null;
}

export interface ScopeSeed {
    readonly scope: ScopeId;
    readonly agent: HarnessKind;
    readonly session: SessionId;
    readonly pin: ViewPane;
    readonly carry: CarryFrom | null;
}

export interface ScopeRows {
    restore(since: Instant): Restored;
    adopt(seed: ScopeSeed, at: Instant): void;
    held(pair: ScopePair, at: Instant): void;
    released(pair: ScopePair, at: Instant): void;
    adopted(view: ScopeId, scopes: readonly ScopeId[], at: Instant): Adopted;
}

export type Grown = 'grew' | 'still';

export interface TranscriptGrowth {
    grew(source: SourcePath, cursor: Count, since: Instant): Grown;
}

export interface ScopeBook {
    active(): BookState;
    enable(use?: BookUse): void;
    adoptedOf(view: ScopeId): Adopted;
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

export const agentOfScope = (scope: ScopeId): HarnessKind => must(parseHarnessKind(scope.slice(SESSION_PREFIX.length, scope.indexOf(':', SESSION_PREFIX.length))));

export const sessionOfScope = (scope: ScopeId): SessionId => must(parseSessionId(scope.slice(scope.indexOf(':', SESSION_PREFIX.length) + 1)));

export const scopeKindOf = (scope: ScopeId): ScopeKind => (scope.startsWith(SESSION_PREFIX) ? 'session' : 'view');
