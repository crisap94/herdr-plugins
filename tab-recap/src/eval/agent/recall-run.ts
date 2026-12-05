import { countOf, textOf, type Clock, type Count, type Fact, type Text } from '@stateforge-labs/session-ledger';
import type { Labeller } from '#src/adapters/experiment/labeller.ts';
import { pooledBy } from '#src/experiment/pool.ts';
import { answerOf, type Subject } from './recall-answer.ts';
import { restoredOf, setupOf } from './recall-arms.ts';
import { draftsIn, ITEM_INSTRUCTIONS, itemInputOf, itemsFor } from './recall-items.ts';
import { judgeAll } from './recall-judge.ts';
import { recallTally, type RecallTally } from './metrics.ts';
import { answerKey, ARM_IDS, type ArmId, type Cut, type RecallAnswer, type RecallItem, type RecallScore } from './recall-types.ts';

export interface Journal {
    readonly items: readonly RecallItem[];
    readonly answers: readonly RecallAnswer[];
    readonly scores: readonly RecallScore[];
    addItems(items: readonly RecallItem[]): void;
    addAnswer(answer: RecallAnswer): void;
    addScore(score: RecallScore): void;
}

export interface RecallParams {
    readonly seed: Count;
    readonly questions: Count;
    readonly repeats: Count;
    readonly slots: Count;
}

export interface RecallPorts {
    readonly labeller: Pick<Labeller, 'ask'>;
    readonly judge: Pick<Labeller, 'ask'>;
    readonly subject: Subject;
    readonly replay: (cut: Cut) => Promise<readonly Fact[]>;
    readonly journal: Journal;
    readonly clock: Clock;
    readonly log: (line: Text) => void;
}

export interface RecallRun {
    readonly items: readonly RecallItem[];
    readonly answers: readonly RecallAnswer[];
    readonly scores: readonly RecallScore[];
    readonly tally: RecallTally;
}

interface Asking {
    readonly item: RecallItem;
    readonly arm: ArmId;
    readonly repeat: Count;
}

async function drafted(cut: Cut, params: RecallParams, ports: RecallPorts): Promise<void> {
    const made = await ports.labeller.ask(ITEM_INSTRUCTIONS, itemInputOf(cut), draftsIn, cut.id);
    const items = made.answer === null ? [] : itemsFor(cut, made.answer, params.questions);
    ports.journal.addItems(items);
    ports.log(textOf(`${cut.id}: ${items.length} questions kept`));
}

function missingOf(items: readonly RecallItem[], params: RecallParams, done: ReadonlySet<Text>): readonly Asking[] {
    const wanted = items.flatMap((item) => ARM_IDS.flatMap((arm) => Array.from({ length: params.repeats }, (_, at) => ({ item, arm, repeat: countOf(at) }))));
    return wanted.filter((each) => !done.has(answerKey({ item: each.item.id, arm: each.arm, repeat: each.repeat })));
}

async function answeredCut(cut: Cut, items: readonly RecallItem[], params: RecallParams, ports: RecallPorts): Promise<void> {
    const todo = missingOf(items, params, new Set(ports.journal.answers.map((answer) => answerKey(answer))));
    if (todo.length === 0) return;
    const facts = await ports.replay(cut);
    const restored = await restoredOf(facts, cut.at);
    await pooledBy(todo, params.slots, async (asking) => {
        const setup = setupOf(asking.arm, cut, asking.item, restored);
        ports.journal.addAnswer(await answerOf(ports.subject, setup, { item: asking.item.id, arm: asking.arm, repeat: asking.repeat }, ports.clock));
    });
    ports.log(textOf(`${cut.id}: ${todo.length} answers`));
}

export async function runRecall(cuts: readonly Cut[], params: RecallParams, ports: RecallPorts): Promise<RecallRun> {
    const { journal } = ports;
    const known = new Set(journal.items.map((item) => item.cut));
    await pooledBy(cuts.filter((cut) => !known.has(cut.id)), params.slots, (cut) => drafted(cut, params, ports));
    await pooledBy(cuts, countOf(1), (cut) => answeredCut(cut, journal.items.filter((item) => item.cut === cut.id), params, ports));
    const judged = new Set(journal.scores.map((score) => answerKey(score)));
    const unjudged = journal.answers.filter((answer) => !judged.has(answerKey(answer)));
    const byItem = new Map(journal.items.map((item) => [item.id, item]));
    for (const score of await judgeAll(ports.judge, unjudged, byItem, params.seed, params.slots)) journal.addScore(score);
    return { items: journal.items, answers: journal.answers, scores: journal.scores, tally: recallTally(journal.scores, params.seed) };
}
