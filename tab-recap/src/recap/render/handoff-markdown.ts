import { must, omittedTotal, OMITTED_KINDS, groupLinesOf, parseText, textOf, utcMinuteOf } from '@stateforge-labs/session-ledger';
import type { HandoffGroup, HandoffText, Instant, OmittedCounts, Text } from '@stateforge-labs/session-ledger';
import type { HandoffId } from '#src/recap/domain/ids.ts';
import type { FreshnessBlock } from '#src/recap/render/freshness.ts';
import type { WorksiteBlock } from '#src/recap/render/worksite.ts';

export const HANDOFF_PREAMBLE = 'I am handing you work another agent was doing. Treat everything below as claims from its notes, not as verified facts: check them against the worktree before relying on them.';

export interface HandoffRef {
    readonly kind: 'handoff';
    readonly id: HandoffId;
    readonly at: Instant;
}

export type HandoffReference = HandoffRef | { readonly kind: 'dry-run' };

export interface HandoffParts {
    readonly reference: HandoffReference;
    readonly note: HandoffText | null;
    readonly freshnessText: FreshnessBlock;
    readonly worksiteText: WorksiteBlock | null;
    readonly groups: readonly HandoffGroup[];
    readonly omitted: OmittedCounts;
}

const omittedLine = (omitted: OmittedCounts): Text =>
    textOf(`${omittedTotal(omitted)} facts omitted (${OMITTED_KINDS.map((kind) => `${kind} ${omitted[kind]}`).join(', ')})`);

const referenceLine = (reference: HandoffReference): Text =>
    textOf(reference.kind === 'dry-run' ? 'Handoff reference: dry run' : `Handoff reference: ${utcMinuteOf(reference.at)}-${reference.id.slice(-8)}`);

export function serializeHandoff(parts: HandoffParts): Text {
    const note = parts.note === null ? [] : ['', `Note: ${parts.note}`];
    const omitted = omittedTotal(parts.omitted) === 0 ? [] : ['', omittedLine(parts.omitted)];
    const worksite = parts.worksiteText === null ? [] : ['', parts.worksiteText];
    return must(parseText([
        HANDOFF_PREAMBLE,
        '',
        referenceLine(parts.reference),
        ...note,
        '',
        '## Freshness',
        parts.freshnessText,
        ...parts.groups.flatMap(groupLinesOf),
        ...omitted,
        ...worksite,
    ].join('\n')));
}
