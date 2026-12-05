import type { ByteBudget } from '#src/recap/domain/byte-budget.ts';
import { textOf } from '#src/recap/domain/text.ts';
import type { FittedHandoff } from './handoff-budget.ts';
import { fitGroups } from './handoff-budget.ts';
import { HANDOFF_GROUP_IDS, type HandoffGroupId } from './handoff-content.ts';
import { groupLinesOf, omittedTotal } from './handoff-markdown.ts';
import type { RestoreBody } from './restore-content.ts';
import { utcMinuteOf } from './utc-minute.ts';

const RESTORE_LAST_TO_GO: readonly HandoffGroupId[] = HANDOFF_GROUP_IDS.filter((id) => id !== 'goal');

export function fitRestore(body: RestoreBody, budget: ByteBudget): FittedHandoff {
    const opening = `These are my notes on where my work stood, last brought up to date at ${utcMinuteOf(body.lastRunAt)}. They can lag behind what happened after that: I check them against the worktree before I rely on them.`;
    return fitGroups(body, budget, (shown): FittedHandoff => {
        const left = omittedTotal(shown.omitted) + shown.trimmed;
        const leftOut = left === 0 ? [] : ['', left === 1 ? '1 older note left out' : `${left} older notes left out`];
        return { kind: 'text', text: textOf([opening, ...shown.groups.flatMap(groupLinesOf), ...leftOut].join('\n')), omitted: shown.omitted };
    }, RESTORE_LAST_TO_GO);
}
