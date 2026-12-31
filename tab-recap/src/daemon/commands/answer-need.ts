import type { DaemonApiPort } from '#src/ports/daemon-commands.ts';
import { scopedStore } from '#src/adapters/db/scoped-reads.ts';
import type { ScopeId } from '#src/recap/domain/ids.ts';
import type { Wired } from '../wired.ts';
import { NO } from '#src/recap/domain/gui-tab-parts.ts';
import { AnsweredByHand } from '#src/recap/application/need-answer.ts';
import type { CommandMaker } from './deps.ts';
import { tabKnown } from './refresh.ts';

type Answered = ReturnType<DaemonApiPort['answerNeed']>;

export function republishTab(wired: Wired, tab: ScopeId): void {
    const view = wired.store.views.readTab(tab);
    if (view !== null) { wired.store.views.writeTab(view); }
}

export const makeAnswerNeed: CommandMaker<'answerNeed'> = (deps) => (tab, need): Answered => {
    const wired = deps.wired();
    if (tabKnown(wired, tab) === NO) { return Promise.resolve({ kind: 'refused', reason: 'unknown-tab', detail: null }); }
    const scoped = scopedStore(wired.store);
    const answered = new AnsweredByHand({ ledger: scoped.ledger, stories: scoped.stories, now: deps.now }).answer(tab, need);
    if (answered.kind === 'answered') {
        republishTab(wired, tab);
        return Promise.resolve({ kind: 'ok', value: { id: need, tab, isOpen: NO } });
    }
    if (answered.kind === 'unknown') { return Promise.resolve(answered); }
    return Promise.resolve({ kind: 'refused', reason: answered.reason, detail: null });
};
