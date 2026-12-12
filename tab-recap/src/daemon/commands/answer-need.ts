import type { DaemonApiPort } from '#src/ports/daemon-commands.ts';
import { scopedStore } from '#src/adapters/db/scoped-reads.ts';
import { NO } from '#src/recap/domain/gui-tab-parts.ts';
import { AnsweredByHand } from '#src/recap/application/need-answer.ts';
import type { CommandMaker } from './deps.ts';
import { tabKnown } from './refresh.ts';

type Answered = ReturnType<DaemonApiPort['answerNeed']>;

export const makeAnswerNeed: CommandMaker<'answerNeed'> = (deps) => (tab, need): Answered => {
    const wired = deps.wired();
    if (tabKnown(wired, tab) === NO) { return Promise.resolve({ kind: 'refused', reason: 'unknown-tab', detail: null }); }
    const scoped = scopedStore(wired.store);
    const answered = new AnsweredByHand({ ledger: scoped.ledger, stories: scoped.stories, now: deps.now }).answer(tab, need);
    if (answered.kind === 'answered') { return Promise.resolve({ kind: 'ok', value: { id: need, tab, isOpen: NO } }); }
    if (answered.kind === 'unknown') { return Promise.resolve(answered); }
    return Promise.resolve({ kind: 'refused', reason: answered.reason, detail: null });
};
