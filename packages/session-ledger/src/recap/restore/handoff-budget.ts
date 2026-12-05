import { must } from '#src/protocol/result.ts';
import { fits } from '#src/recap/domain/byte-budget.ts';
import type { ByteBudget } from '#src/recap/domain/byte-budget.ts';
import { countOf, parseCount, type Count } from '#src/recap/domain/count.ts';
import type { Text } from '#src/recap/domain/text.ts';
import { compareIds } from './handoff-content.ts';
import type { HandoffEntry, HandoffGroup, HandoffGroupId } from './handoff-content.ts';
import type { OmittedCounts } from './handoff-markdown.ts';

export type FittedHandoff = { readonly kind: 'text'; readonly text: Text; readonly omitted: OmittedCounts } | { readonly kind: 'too-large' };

export interface GroupsFit {
    readonly groups: readonly HandoffGroup[];
    readonly withheld: Count;
}

export interface GroupsShown {
    readonly groups: readonly HandoffGroup[];
    readonly omitted: OmittedCounts;
    readonly trimmed: Count;
}

export type GroupsText = (shown: GroupsShown) => FittedHandoff;

const FIRST_TO_GO: readonly HandoffGroupId[] = ['now', 'next'];
const SECOND_TO_GO: readonly HandoffGroupId[] = ['done', 'links', 'closed'];

type Dropped = Partial<Record<HandoffGroupId, Count>>;

interface Victim {
    readonly group: HandoffGroupId;
    readonly entry: HandoffEntry;
}

const byteLength = (text: Text): Count => countOf(new TextEncoder().encode(text).byteLength);

const groupCountOf = (fit: GroupsFit, dropped: Dropped, id: HandoffGroupId): Count => must(parseCount((fit.groups.find((group) => group.id === id)?.capped ?? 0) + (dropped[id] ?? 0)));

const omittedOf = (fit: GroupsFit, dropped: Dropped): OmittedCounts => ({
    done: groupCountOf(fit, dropped, 'done'),
    links: groupCountOf(fit, dropped, 'links'),
    closed: groupCountOf(fit, dropped, 'closed'),
    now: groupCountOf(fit, dropped, 'now'),
    next: groupCountOf(fit, dropped, 'next'),
    withheld: must(parseCount(fit.withheld)),
});

const olderOf = (held: Victim, candidate: Victim): Victim => {
    const [a, b] = [candidate.entry, held.entry];
    return (a.lastAt === b.lastAt ? compareIds(a.id, b.id) < 0 : a.lastAt < b.lastAt) ? candidate : held;
};

const oldestIn = (groups: readonly HandoffGroup[], pool: readonly HandoffGroupId[]): Victim | null =>
    groups
        .filter((group) => pool.includes(group.id))
        .flatMap((group) => group.entries.map((entry): Victim => ({ group: group.id, entry })))
        .reduce<Victim | null>((oldest, candidate) => (oldest === null ? candidate : olderOf(oldest, candidate)), null);

const victimOf = (groups: readonly HandoffGroup[], lastToGo: readonly HandoffGroupId[]): Victim | null => oldestIn(groups, FIRST_TO_GO) ?? oldestIn(groups, SECOND_TO_GO) ?? oldestIn(groups, lastToGo);

const trimmedOf = (dropped: Dropped, lastToGo: readonly HandoffGroupId[]): Count => countOf(lastToGo.filter((id) => !FIRST_TO_GO.includes(id) && !SECOND_TO_GO.includes(id)).reduce((sum, id) => sum + (dropped[id] ?? 0), 0));

const without = (groups: readonly HandoffGroup[], victim: Victim): readonly HandoffGroup[] =>
    groups.map((group) => (group.id === victim.group ? { ...group, entries: group.entries.filter((entry) => entry !== victim.entry) } : group));

export function fitGroups(fit: GroupsFit, budget: ByteBudget, textOf: GroupsText, lastToGo: readonly HandoffGroupId[] = []): FittedHandoff {
    let groups = fit.groups;
    const dropped: Dropped = {};
    for (;;) {
        const shown = textOf({ groups, omitted: omittedOf(fit, dropped), trimmed: trimmedOf(dropped, lastToGo) });
        if (shown.kind === 'text' && fits(budget, byteLength(shown.text))) {
            return shown;
        }
        const victim = victimOf(groups, lastToGo);
        if (victim === null) {
            return { kind: 'too-large' };
        }
        groups = without(groups, victim);
        Object.assign(dropped, { [victim.group]: countOf((dropped[victim.group] ?? 0) + 1) });
    }
}
