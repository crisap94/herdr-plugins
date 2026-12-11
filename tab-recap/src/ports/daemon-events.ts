import type { Count, Duration, Instant, NonEmptyText } from '@stateforge-labs/session-ledger';
import type { Flag } from '#src/recap/domain/gui-tab-parts.ts';
import type { ScopeId } from '#src/recap/domain/ids.ts';

export type EventTopic = 'index' | 'tab' | 'notice' | 'settings' | 'hosts' | 'daemon';

export interface DaemonEvent {
    readonly seq: Count;
    readonly topic: EventTopic;
    readonly tab: ScopeId | null;
    readonly at: Instant;
}

export interface EventRead {
    readonly seq: Count;
    readonly reset: Flag;
    readonly events: readonly DaemonEvent[];
}

export type WakeKind = 'handoff' | 'compaction';

export interface DaemonEvents {
    current(): Count;
    waiting(): Count;
    publish(topic: EventTopic, tab: ScopeId | null): void;
    since(seen: Count): EventRead;
    wait(seen: Count, hold: Duration, gone: AbortSignal): Promise<EventRead>;
    changed(kind: WakeKind, id: NonEmptyText): void;
    waitFor(kind: WakeKind, id: NonEmptyText, hold: Duration, gone: AbortSignal): Promise<Flag>;
    close(): void;
}
