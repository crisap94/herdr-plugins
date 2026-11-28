import type { Count } from '#src/recap/domain/count.ts';
import type { Instant } from '#src/recap/domain/time.ts';
import type { HandoffGroup } from './handoff-content.ts';

export interface RestoreBody {
    readonly kind: 'content';
    readonly lastRunAt: Instant;
    readonly groups: readonly HandoffGroup[];
    readonly withheld: Count;
}

export interface RestoreNothing {
    readonly kind: 'empty';
}

export type RestoreContent = RestoreBody | RestoreNothing;
