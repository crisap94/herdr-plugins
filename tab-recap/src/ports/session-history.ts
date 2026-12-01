import type { Count, Fact, Instant, Text } from '@stateforge-labs/session-ledger';
import type { ScopeId, SessionKey } from '#src/recap/domain/ids.ts';
import type { RecapHostName } from './recap-host.ts';

export type SessionShare = 'on' | 'off';

export const SESSION_SHARE_DEFAULT: SessionShare = 'on';

export const sessionShareOf = (setting: Text | undefined): SessionShare => (setting?.trim().toLowerCase() === 'off' ? 'off' : SESSION_SHARE_DEFAULT);

export interface SharedStory {
    readonly text: Text;
    readonly at: Instant;
}

export interface SharedTask {
    readonly key: Text;
    readonly name: Text | null;
    readonly story: SharedStory | null;
    readonly facts: readonly Fact[];
    readonly more: Count;
}

export interface SharedOrigin {
    readonly tab: ScopeId;
    readonly host: RecapHostName | null;
    readonly tasks: readonly SharedTask[];
}

export interface SharedLane {
    readonly pane: SessionKey;
    readonly origins: readonly SharedOrigin[];
}

export interface SessionHistory {
    sharedFor(view: ScopeId, panes: readonly SessionKey[]): readonly SharedLane[];
}

export const NO_SESSION_HISTORY: SessionHistory = { sharedFor: (): readonly SharedLane[] => [] };
