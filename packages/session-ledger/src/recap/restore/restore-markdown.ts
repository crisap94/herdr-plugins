import type { ByteBudget } from '#src/recap/domain/byte-budget.ts';
import { textOf, type Text } from '#src/recap/domain/text.ts';
import type { FittedHandoff } from './handoff-budget.ts';
import { fitGroups } from './handoff-budget.ts';
import { HANDOFF_GROUP_IDS, type HandoffGroupId } from './handoff-content.ts';
import { groupLinesOf, markedGroupLinesOf, omittedTotal, type EntryMark } from './handoff-markdown.ts';
import type { RestoreBody } from './restore-content.ts';
import { utcMinuteOf } from './utc-minute.ts';

const RESTORE_LAST_TO_GO: readonly HandoffGroupId[] = HANDOFF_GROUP_IDS.filter((id) => id !== 'goal');

export interface RestoreIds {
    readonly mark: EntryMark;
    readonly closing: Text;
}

export function fitRestore(body: RestoreBody, budget: ByteBudget, ids: RestoreIds | null = null): FittedHandoff {
    const opening = `These are my notes on where my work stood, last brought up to date at ${utcMinuteOf(body.lastRunAt)}. They can lag behind what happened after that: I check them against the worktree before I rely on them.`;
    const lines = ids === null ? groupLinesOf : markedGroupLinesOf(ids.mark);
    const closing = ids === null ? [] : ['', ids.closing];
    return fitGroups(body, budget, (shown): FittedHandoff => {
        const left = omittedTotal(shown.omitted) + shown.trimmed;
        const leftOut = left === 0 ? [] : ['', left === 1 ? '1 older note left out' : `${left} older notes left out`];
        return { kind: 'text', text: textOf([opening, ...shown.groups.flatMap(lines), ...leftOut, ...closing].join('\n')), omitted: shown.omitted };
    }, RESTORE_LAST_TO_GO);
}
