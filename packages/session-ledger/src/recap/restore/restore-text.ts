import type { RestoreFacts } from '#src/contract/engine.ts';
import { must } from '#src/protocol/result.ts';
import type { ByteBudget } from '#src/recap/domain/byte-budget.ts';
import type { ForbiddenPatterns } from '#src/recap/domain/forbidden-words.ts';
import { parseText, type Text } from '#src/recap/domain/text.ts';
import { instant } from '#src/recap/domain/time.ts';
import { groupedFactsOf } from './handoff-groups.ts';
import type { RestoreContent } from './restore-content.ts';
import { fitRestore, type RestoreIds } from './restore-markdown.ts';

export function restoreContentOf(facts: RestoreFacts, forbidden: ForbiddenPatterns): RestoreContent {
    if (facts.lastRun === null) {
        return { kind: 'empty' };
    }
    const grouped = groupedFactsOf(facts, forbidden);
    if (grouped.kind === 'refused') {
        return { kind: 'empty' };
    }
    return { kind: 'content', lastRunAt: instant(facts.lastRun.at), groups: grouped.groups, withheld: grouped.withheld };
}

export function restoreTextOf(facts: RestoreFacts, budget: ByteBudget, forbidden: ForbiddenPatterns, ids: RestoreIds | null = null): Text {
    const content = restoreContentOf(facts, forbidden);
    const fitted = content.kind === 'content' ? fitRestore(content, budget, ids) : null;
    return must(parseText(fitted?.kind === 'text' ? fitted.text : ''));
}
