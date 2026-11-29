import { type TokenName, type TokenValue } from '@stateforge-labs/herdr-sdk/pane-tokens';
import type { Reconciliation } from '#src/recap/domain/fold.ts';
import type { SessionKey, ScopeId } from '#src/recap/domain/ids.ts';
import type { Text } from '@stateforge-labs/session-ledger';
import type { Unknown } from '@stateforge-labs/session-ledger';

export interface FleetTopic {
    readonly type: Text;
    readonly pane?: SessionKey;
}

export interface FleetFrame {
    readonly event: Text;
    readonly payload: Text;
}

export type FleetPaneTokens = ReadonlyMap<TokenName, TokenValue>;

export interface FleetSnapshot {
    readonly kind: 'snapshot';
    readonly seen: Reconciliation;
    readonly focusedTab: ScopeId | null;
    readonly paneTokens: ReadonlyMap<SessionKey, FleetPaneTokens>;
}

export type FleetSnapshotResult = FleetSnapshot | Unknown;

export interface FleetFrames {
    frames(): AsyncIterable<FleetFrame, void, undefined>;
    close(): void;
}

export interface FleetStream {
    readonly kind: 'stream';
    readonly stream: FleetFrames;
}

export type FleetStreamResult = FleetStream | Unknown;

export interface FleetFeed {
    snapshot(): Promise<FleetSnapshotResult>;
    subscribe(topics: readonly FleetTopic[]): Promise<FleetStreamResult>;
}
