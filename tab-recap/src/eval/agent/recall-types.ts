import { textOf, type Count, type Instant, type Milliseconds, type Text, type Usd } from '@stateforge-labs/session-ledger';
import type { Flag } from '#src/experiment/stats.ts';

export type ArmId = 'A' | 'B' | 'C';

export const ARM_IDS: readonly ArmId[] = ['A', 'B', 'C'];

export type QuestionKind = 'decision' | 'why' | 'open-work';

export const QUESTION_KINDS: readonly QuestionKind[] = ['decision', 'why', 'open-work'];

export const parseQuestionKind = (input: unknown): QuestionKind | null => QUESTION_KINDS.find((kind) => kind === input) ?? null;

export type Grade = 'full' | 'half' | 'none' | 'abstain';

export const GRADES: readonly Grade[] = ['full', 'half', 'none', 'abstain'];

export const parseGrade = (input: unknown): Grade | null => GRADES.find((grade) => grade === input) ?? null;

export interface Cut {
    readonly id: Text;
    readonly source: Text;
    readonly boundary: Count;
    readonly at: Instant;
    readonly lines: readonly Text[];
    readonly window: Text;
    readonly compaction: Text;
}

export interface RecallItem {
    readonly id: Text;
    readonly cut: Text;
    readonly kind: QuestionKind;
    readonly question: Text;
    readonly gold: Text;
    readonly quote: Text;
}

export interface RecallAnswer {
    readonly item: Text;
    readonly arm: ArmId;
    readonly repeat: Count;
    readonly text: Text | null;
    readonly calls: Count;
    readonly costUsd: Usd;
    readonly tookMs: Milliseconds;
    readonly unknown: Text | null;
}

export interface RecallScore {
    readonly item: Text;
    readonly arm: ArmId;
    readonly repeat: Count;
    readonly grade: Grade;
    readonly confidentWrong: Flag;
    readonly blind: Text;
}

export const answerKey = (answer: Pick<RecallAnswer, 'item' | 'arm' | 'repeat'>): Text => textOf(`${answer.item}|${answer.arm}|${answer.repeat}`);
