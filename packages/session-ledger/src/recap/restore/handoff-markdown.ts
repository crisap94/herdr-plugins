import { must } from '#src/protocol/result.ts';
import { parseCount, type Count } from '#src/recap/domain/count.ts';
import { textOf, type Text } from '#src/recap/domain/text.ts';
import { instant } from '#src/recap/domain/time.ts';
import type { HandoffEntry, HandoffGroup, HandoffGroupId } from './handoff-content.ts';
import { utcMinuteOf } from './utc-minute.ts';

export const OMITTED_KINDS = ['done', 'links', 'closed', 'now', 'next', 'withheld'] as const;
export type OmittedKind = (typeof OMITTED_KINDS)[number];
export type OmittedCounts = Readonly<Record<OmittedKind, Count>>;

const HEADINGS: Readonly<Record<HandoffGroupId, string>> = {
    goal: 'Goal',
    now: 'Now',
    needs: 'Needs',
    done: 'Done',
    decisions: 'Decisions',
    next: 'Next',
    links: 'Links',
    rules: 'Rules',
    closed: 'Recently closed',
};

export const omittedTotal = (omitted: OmittedCounts): Count => must(parseCount(OMITTED_KINDS.reduce((sum, kind) => sum + omitted[kind], 0)));

const entryLines = (group: HandoffGroup, entry: HandoffEntry): readonly Text[] => [
    textOf(`- ${utcMinuteOf(instant(entry.lastAt))} ${entry.text}`),
    ...(entry.reason === null ? [] : [textOf(`  - ${group.id === 'closed' ? 'closed' : 'reason'}: ${entry.reason}`)]),
];

export const groupLinesOf = (group: HandoffGroup): readonly Text[] =>
    group.entries.length === 0 ? [] : [textOf(''), textOf(`## ${HEADINGS[group.id]}`), ...group.entries.flatMap((entry) => entryLines(group, entry))];
