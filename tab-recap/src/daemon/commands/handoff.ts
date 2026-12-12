import { textOf } from '@stateforge-labs/session-ledger';
import { NOTE_LIMIT } from '@stateforge-labs/recap-view';
import { handoffIdOf } from '#src/adapters/db/handoff-ids.ts';
import type { DaemonApiPort, HandoffAskIn } from '#src/ports/daemon-commands.ts';
import type { HandoffAskRecord } from '#src/ports/requests.ts';
import { NO, YES, type Flag } from '#src/recap/domain/gui-tab-parts.ts';
import { collapsedText } from '#src/recap/domain/text-collapse.ts';
import type { SessionKey, ScopeId } from '#src/recap/domain/ids.ts';
import type { Wired } from '../wired.ts';
import { failureLog } from '../daemon-stop.ts';
import type { CommandDeps, CommandMaker } from './deps.ts';
import { tabKnown } from './refresh.ts';

type Refusal = 'note-too-long' | 'unknown-tab' | 'unknown-pane';

const laneListed = (wired: Wired, tab: ScopeId, pane: SessionKey): Flag => (wired.router.current.lanes.has(pane) || wired.store.views.readTab(tab)?.lanes.some((lane) => lane.pane === pane) === true ? YES : NO);

function refusalOf(wired: Wired, ask: HandoffAskIn): Refusal | null {
    if (tabKnown(wired, ask.tab) === NO) { return 'unknown-tab'; }
    if (ask.note !== null && Array.from(collapsedText(ask.note, 'remove')).length > NOTE_LIMIT) { return 'note-too-long'; }
    const sourceMissing = ask.closed === null && laneListed(wired, ask.tab, ask.from) === NO;
    return sourceMissing || laneListed(wired, ask.tab, ask.to) === NO ? 'unknown-pane' : null;
}

const rowOf = (deps: CommandDeps, ask: HandoffAskIn): HandoffAskRecord => ({
    id: handoffIdOf(Uint8Array.from(Buffer.from(deps.newId().replaceAll('-', ''), 'hex'))), at: deps.now(), tab: ask.tab, pane: ask.from, toPane: ask.to,
    refresh: ask.isRefreshFirst === YES ? 'refresh-first' : 'as-is', note: ask.note,
    source: ask.closed === null ? { kind: 'live' } : { kind: 'closed', closedAt: ask.closed.closedAt },
});

type Handed = ReturnType<DaemonApiPort['handoff']>;

export const makeHandoff: CommandMaker<'handoff'> = (deps) => (ask): Handed => {
    const wired = deps.wired();
    const refusal = refusalOf(wired, ask);
    if (refusal !== null) { return Promise.resolve({ kind: 'refused', reason: refusal, detail: null }); }
    const row = rowOf(deps, ask);
    void failureLog(deps.daemon.log, textOf(`handoff ${row.id}`), wired.handoffs.take([row]));
    return Promise.resolve({ kind: 'ok', value: { id: row.id, tab: ask.tab, from: ask.from, to: ask.to, state: 'taken', outcome: null, reason: null, createdAt: row.at, updatedAt: row.at, text: null } });
};
