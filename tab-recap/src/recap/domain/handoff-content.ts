import type { Count, HandoffGroup, HandoffText } from '@stateforge-labs/session-ledger';
import type { HandoffReason } from './handoff-outcome.ts';
import type { Freshness } from './freshness.ts';
import type { WorksiteSnapshot } from './worksite.ts';

export interface HandoffBody {
    readonly kind: 'content';
    readonly note: HandoffText | null;
    readonly freshness: Freshness;
    readonly worksite: WorksiteSnapshot;
    readonly groups: readonly HandoffGroup[];
    readonly withheld: Count;
}

export type HandoffRefusal = Extract<HandoffReason, 'ledger-empty' | 'content-empty'>;

export type HandoffContent = HandoffBody | { readonly kind: 'refused'; readonly reason: HandoffRefusal };
