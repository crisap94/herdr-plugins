import { countOf, must, parseMilliseconds, usdOf } from '@stateforge-labs/session-ledger';
import { parseFilledTextOrNull, type Row } from '#src/adapters/transcripts/jsonl.ts';
import { ARM_IDS, parseGrade, parseQuestionKind, type RecallAnswer, type RecallItem, type RecallScore } from './recall-types.ts';

export function itemFromRow(row: Row): RecallItem | null {
    const [id, cut, kind, question, gold, quote] = [parseFilledTextOrNull(row['id']), parseFilledTextOrNull(row['cut']), parseQuestionKind(row['kind']), parseFilledTextOrNull(row['question']), parseFilledTextOrNull(row['gold']), parseFilledTextOrNull(row['quote'])];
    return id === null || cut === null || kind === null || question === null || gold === null || quote === null ? null : { id, cut, kind, question, gold, quote };
}

export function answerFromRow(row: Row): RecallAnswer | null {
    const [item, arm] = [parseFilledTextOrNull(row['item']), ARM_IDS.find((each) => each === row['arm'])];
    if (item === null || arm === undefined) return null;
    const took = parseMilliseconds(Number(row['tookMs']) || 0);
    return {
        item, arm, repeat: countOf(Number(row['repeat']) || 0), text: parseFilledTextOrNull(row['text']), calls: countOf(Number(row['calls']) || 0), costUsd: usdOf(Number(row['costUsd']) || 0),
        tookMs: took.kind === 'ok' ? took.value : must(parseMilliseconds(0)), unknown: parseFilledTextOrNull(row['unknown']),
    };
}

export function scoreFromRow(row: Row): RecallScore | null {
    const [item, arm, grade, blind] = [parseFilledTextOrNull(row['item']), ARM_IDS.find((each) => each === row['arm']), parseGrade(row['grade']), parseFilledTextOrNull(row['blind'])];
    return item === null || arm === undefined || grade === null || blind === null ? null : { item, arm, repeat: countOf(Number(row['repeat']) || 0), grade, confidentWrong: row['confidentWrong'] === 'yes' ? 'yes' : 'no', blind };
}
