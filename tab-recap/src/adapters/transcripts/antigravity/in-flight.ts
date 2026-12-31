import { scanAntigravityInFlight } from '@stateforge-labs/harness-adapters/antigravity';
import type { AntigravityRecord } from '@stateforge-labs/harness-adapters/antigravity';
import { backgroundItem, backgroundLabel, backgroundTool, runningOf, textOf } from '@stateforge-labs/session-ledger';
import type { BackgroundSplit, InFlightResult } from '@stateforge-labs/session-ledger';

export const ANTIGRAVITY_SPLIT: BackgroundSplit = { kind: 'separates' };

export function antigravityInFlightOf(records: readonly AntigravityRecord[]): InFlightResult {
    const scan = scanAntigravityInFlight(records);
    const background = scan.backgroundTasks.map((task) =>
        backgroundItem(backgroundTool(textOf('task')), backgroundLabel(textOf(task.taskId))));
    return { kind: 'in-flight', count: runningOf(scan.activeSteps.length), background };
}
