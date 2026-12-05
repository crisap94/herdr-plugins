import { countOf, must, parseText, textOf, type Count, type Text } from '@stateforge-labs/session-ledger';
import { parseFilledTextOrNull, parseRowsOrEmpty, type Row } from '#src/adapters/transcripts/jsonl.ts';
import { wordsIn, type Flag } from '#src/experiment/stats.ts';
import { objectIn } from './reply-json.ts';
import { parseQuestionKind, type Cut, type QuestionKind, type RecallItem } from './recall-types.ts';

export const DRAFTS_PER_CUT: Count = countOf(10);
export const COVERED_AT = 0.8;
export const MIN_QUOTE_CHARS = 12;
const MIN_WORDS = 3;

export interface Draft {
    readonly kind: QuestionKind;
    readonly question: Text;
    readonly answer: Text;
    readonly quote: Text;
}

export const ITEM_INSTRUCTIONS: Text = textOf([
    'You write recall questions for a test. Input: one JSON object with "transcript" and "compaction".',
    '"transcript" is the text of a coding session before the session was compacted. "compaction" is the text the harness kept after the compaction.',
    '',
    `Write ${DRAFTS_PER_CUT} questions. Each question asks about a decision the operator or the agent made, why it was made, or work that is still open.`,
    'A person who works on after the compaction would need the answer. Ask about facts that "compaction" does NOT state.',
    '',
    'For each question give:',
    '- "kind": decision, why or open-work.',
    '- "question": one self-contained question. Do not say "the transcript" or "above".',
    '- "answer": the gold answer, at most 40 words, true according to "transcript".',
    '- "quote": a verbatim part of "transcript" that shows the answer, at most 300 characters. Copy it character by character.',
    '',
    'Answer with JSON only, no code fence: {"questions":[{"kind":"decision","question":"…","answer":"…","quote":"…"}]}',
].join('\n'));

function draftOf(row: Row): Draft | null {
    const [kind, question, answer, quote] = [parseQuestionKind(row['kind']), parseFilledTextOrNull(row['question']), parseFilledTextOrNull(row['answer']), parseFilledTextOrNull(row['quote'])];
    return kind === null || question === null || answer === null || quote === null ? null : { kind, question, answer, quote };
}

export function draftsIn(reply: Text): readonly Draft[] | null {
    const found = objectIn(reply);
    const rows = found === null ? [] : parseRowsOrEmpty(found['questions']);
    const drafts = rows.flatMap((row) => draftOf(row) ?? []);
    return drafts.length === 0 ? null : drafts;
}

export const flatText = (text: Text): Text => textOf(text.replaceAll(/\s+/gu, ' ').trim().toLowerCase());

export function covered(answer: Text, compaction: Text): Flag {
    const [gold, kept] = [flatText(answer), flatText(compaction)];
    if (kept.includes(gold)) return 'yes';
    const words = wordsIn(answer);
    if (words.size < MIN_WORDS) return 'no';
    const have = wordsIn(compaction);
    return [...words].filter((word) => have.has(word)).length / words.size >= COVERED_AT ? 'yes' : 'no';
}

export function quoted(quote: Text, window: Text): Flag {
    return flatText(quote).length >= MIN_QUOTE_CHARS && flatText(window).includes(flatText(quote)) ? 'yes' : 'no';
}

export function itemsFor(cut: Cut, drafts: readonly Draft[], keep: Count): readonly RecallItem[] {
    const seen = new Set<Text>();
    const kept: RecallItem[] = [];
    for (const draft of drafts) {
        const same = flatText(draft.question);
        if (seen.has(same) || quoted(draft.quote, cut.window) === 'no' || covered(draft.answer, cut.compaction) === 'yes' || covered(draft.quote, cut.compaction) === 'yes') continue;
        seen.add(same);
        kept.push({ id: must(parseText(`${cut.id}/q${kept.length + 1}`)), cut: cut.id, kind: draft.kind, question: draft.question, gold: draft.answer, quote: draft.quote });
        if (kept.length >= keep) break;
    }
    return kept;
}

export const itemInputOf = (cut: Cut): Row => ({ transcript: cut.window, compaction: cut.compaction });
