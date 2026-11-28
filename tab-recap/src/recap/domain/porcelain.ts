import type { Count } from '@stateforge-labs/session-ledger';
import type { AheadCount, BranchName } from '@stateforge-labs/workplaces-git';

export type TrackedCount = Count;
export type UntrackedCount = Count;

export interface PorcelainReading {
    readonly branch: BranchName;
    readonly ahead: AheadCount;
    readonly tracked: TrackedCount;
    readonly untracked: UntrackedCount;
}
