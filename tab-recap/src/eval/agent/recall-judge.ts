import { must, parseText, textOf, type Count, type Text } from '@stateforge-labs/session-ledger';
import type { Labeller } from '#src/adapters/experiment/labeller.ts';
import { pooledBy } from '#src/experiment/pool.ts';
import { drawsOf, shuffledBy } from '#src/experiment/seeded.ts';
import { objectIn } from './reply-json.ts';
import { parseGrade, type Grade, type RecallAnswer, type RecallItem, type RecallScore } from './recall-types.ts';
import type { Flag } from '#src/experiment/stats.ts';

export const JUDGE_INSTRUCTIONS: Text = textOf([
    'You grade one answer to a recall question. Input: one JSON object with "question", "gold_answer", "evidence" and "answer".',
    '"gold_answer" is true. "evidence" is a verbatim part of the session that shows it. Grade "answer" against "gold_answer" only.',
    '',
    'Grades:',
    '- full: "answer" says the same thing as "gold_answer", with no wrong claim.',
    '- half: "answer" has part of "gold_answer", or all of it with a wrong or invented detail.',
    '- none: "answer" does not match "gold_answer", or it contradicts it.',
    '- abstain: "answer" says it does not know, or it gives no answer.',
    '',
    '"confident_wrong" is yes when the grade is none and "answer" states the wrong thing as fact, with no doubt. Otherwise it is no.',
    'Answer with JSON only, no code fence: {"grade":"full","confident_wrong":"no"}',
].join('\n'));

export interface Verdict {
    readonly grade: Grade;
    readonly confidentWrong: Flag;
}

export function gradeIn(reply: Text): Verdict | null {
    const found = objectIn(reply);
    const grade = found === null ? null : parseGrade(found['grade']);
    if (found === null || grade === null) return null;
    return { grade, confidentWrong: found['confident_wrong'] === 'yes' && grade === 'none' ? 'yes' : 'no' };
}

const blindOf = (at: Count): Text => must(parseText(`j${String(at + 1).padStart(5, '0')}`));

export async function judgeAll(judge: Pick<Labeller, 'ask'>, answers: readonly RecallAnswer[], items: ReadonlyMap<Text, RecallItem>, seed: Count, slots: Count): Promise<readonly RecallScore[]> {
    const order = shuffledBy(answers, drawsOf(seed));
    const scored = await pooledBy(order, slots, async (answer, at): Promise<RecallScore | null> => {
        const item = items.get(answer.item);
        const blind = blindOf(at);
        if (item === undefined) return null;
        const base = { item: answer.item, arm: answer.arm, repeat: answer.repeat, blind };
        if (answer.text === null) return { ...base, grade: 'abstain', confidentWrong: 'no' };
        const made = await judge.ask(JUDGE_INSTRUCTIONS, { question: item.question, gold_answer: item.gold, evidence: item.quote, answer: answer.text }, gradeIn, blind);
        return made.answer === null ? null : { ...base, ...made.answer };
    });
    return scored.flatMap((score) => score ?? []);
}
