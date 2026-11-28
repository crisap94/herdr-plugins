import { SECTION_IDS, type FactId } from '#src/recap/domain/fact.ts';
import type { Count } from '#src/recap/domain/count.ts';
import type { Instant } from '#src/recap/domain/time.ts';
import type { HandoffText } from './handoff-sanitize.ts';

export const HANDOFF_GROUP_IDS = [...SECTION_IDS, 'closed'] as const;
export type HandoffGroupId = (typeof HANDOFF_GROUP_IDS)[number];

export interface HandoffEntry {
    readonly id: FactId;
    readonly text: HandoffText;
    readonly firstAt: Instant;
    readonly lastAt: Instant;
    readonly reason: HandoffText | null;
}

export interface HandoffGroup {
    readonly id: HandoffGroupId;
    readonly entries: readonly HandoffEntry[];
    readonly capped: Count;
}

type Ordering = -1 | 0 | 1;

export const compareIds = (a: FactId, b: FactId): Ordering => {
    if (a === b) {
        return 0;
    }
    return a < b ? -1 : 1;
};
