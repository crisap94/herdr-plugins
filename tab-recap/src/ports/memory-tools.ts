import type { Count, Text } from '@stateforge-labs/session-ledger';

export type MemoryEnabled = 'on' | 'off';

export interface OutboxCounts {
    readonly waiting: Count;
    readonly failed: Count;
}

export interface MemoryRecallOptions {
    readonly banks?: readonly Text[];
    readonly tags?: readonly Text[];
    readonly budget?: Count;
}

export interface MemoryReflectOptions {
    readonly bank?: Text;
}

export interface MemoryToolsPort {
    enabled(): MemoryEnabled;
    allowedBanks?(): readonly Text[];
    recall(query: Text, options?: MemoryRecallOptions): Promise<Text>;
    reflect(query: Text, options?: MemoryReflectOptions): Promise<Text>;
}
