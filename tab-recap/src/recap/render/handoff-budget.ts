import { fitGroups } from '@stateforge-labs/session-ledger';
import type { ByteBudget, Count, FittedHandoff, HandoffGroup, HandoffText } from '@stateforge-labs/session-ledger';
import type { FreshnessBlock } from '#src/recap/render/freshness.ts';
import type { WorksiteBlock } from '#src/recap/render/worksite.ts';
import type { HandoffReference } from './handoff-markdown.ts';
import { serializeHandoff } from './handoff-markdown.ts';

export interface HandoffFit {
    readonly reference: HandoffReference;
    readonly note: HandoffText | null;
    readonly freshnessText: FreshnessBlock;
    readonly worksiteText: WorksiteBlock | null;
    readonly groups: readonly HandoffGroup[];
    readonly withheld: Count;
}

export function fitHandoff(fit: HandoffFit, budget: ByteBudget): FittedHandoff {
    return fitGroups(fit, budget, (shown): FittedHandoff => ({
        kind: 'text',
        text: serializeHandoff({ reference: fit.reference, note: fit.note, freshnessText: fit.freshnessText, worksiteText: fit.worksiteText, ...shown }),
        omitted: shown.omitted,
    }));
}
