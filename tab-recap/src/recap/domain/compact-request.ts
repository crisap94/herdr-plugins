import { LIMITS, failureStage, requestId, type FailureStage, type RequestFields, type RequestId } from '@stateforge-labs/herdr-sdk/pane-tokens';
import { COMPACT_ID_GRAMMAR } from '#src/protocol/owner.ts';
import { COMPACT_FAILURES, COMPACT_STAGES, compact, type CompactFailure } from '#src/protocol/exchanges/compact.ts';
import type { ReasonWord } from '#src/protocol/reasons.ts';
import type { AskOutcome } from './ask-outcome.ts';
import { textOf, type Text } from '@stateforge-labs/session-ledger';

export const COMPACT_EXCHANGE = compact.name;
export const VALUE_MAX = LIMITS.valueMax;
export const ANSWER_TTL_MS = 3_600_000;
export const NOT_ACTED: AskOutcome = { kind: 'off' };

export type AskId = RequestId;

export function parseAskId(raw: unknown): AskId | null {
    const id = typeof raw === 'string' ? requestId(raw, COMPACT_ID_GRAMMAR) : null;
    return id !== null && id.kind === 'ok' ? id.value : null;
}

const NOTE_MAX = VALUE_MAX;

export type EndedStage = 'compacted' | 'failed' | 'unconfirmed' | 'skipped';

export type FinalAnswer = typeof COMPACT_STAGES.done | FailureStage<ReasonWord>;

export function finalAnswerOf(stage: EndedStage, reason: CompactFailure | null): FinalAnswer {
    return stage === 'compacted' ? COMPACT_STAGES.done : failureStage(reason ?? (stage === 'skipped' ? COMPACT_FAILURES.skipped : COMPACT_FAILURES.error));
}

export interface CompactFields {
    readonly id: RequestId;
    readonly note?: RequestFields[string];
}

export function noteOf(value: CompactFields): Text | null {
    const note = value['note'];
    return typeof note === 'string' && note.trim() !== '' ? textOf(note.slice(0, NOTE_MAX - value.id.length - 1)) : null;
}
