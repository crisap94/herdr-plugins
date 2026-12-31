import { must, parseNonEmptyText, textOf, type NonEmptyText, type Text } from '@stateforge-labs/session-ledger';
import { NOTE_LIMIT } from '@stateforge-labs/recap-view';
import { handoffIdOf, wireIdOf } from '#src/adapters/db/handoff-ids.ts';
import { handoffPlanner } from '#src/adapters/capability/handoff-plans.ts';
import type { DaemonApiPort, HandoffAskIn, HandoffView } from '#src/ports/daemon-commands.ts';
import type { HandoffAskRecord } from '#src/ports/requests.ts';
import type { AskOutcome } from '#src/recap/domain/ask-outcome.ts';
import { NO, YES, type Flag } from '#src/recap/domain/gui-tab-parts.ts';
import { collapsedText } from '#src/recap/domain/text-collapse.ts';
import type { SessionKey, ScopeId } from '#src/recap/domain/ids.ts';
import type { Wired } from '../wired.ts';
import { failureLog } from '../daemon-stop.ts';
import type { CommandDeps, CommandMaker } from './deps.ts';
import { amendWork, recordWork, scopeKnown, settleWork, type HandoffResult, type WorkNote } from './read-compaction.ts';

type Refusal = 'note-too-long' | 'unknown-tab' | 'unknown-pane' | 'handoff-refused' | 'unsupported';
interface Refused { readonly reason: Refusal; readonly detail: Text | null }

const refusedFor = (reason: Refusal, detail: Text | null = null): Refused => ({ reason, detail });

const laneListed = (wired: Wired, tab: ScopeId, pane: SessionKey): Flag => (wired.router.current.lanes.has(pane) || wired.store.views.readTab(tab)?.lanes.some((lane) => lane.pane === pane) === true ? YES : NO);

function planRefusal(wired: Wired, to: SessionKey): Refused | null {
    const agent = wired.router.current.lanes.get(to)?.agent;
    const plan = agent === undefined ? null : handoffPlanner.forKind(agent);
    return plan !== null && plan.kind === 'unsupported' ? refusedFor('unsupported', textOf(plan.reason)) : null;
}

function refusalOf(wired: Wired, ask: HandoffAskIn): Refused | null {
    if (scopeKnown(wired, ask.tab) === NO) { return refusedFor('unknown-tab'); }
    if (ask.note !== null && Array.from(collapsedText(ask.note, 'remove')).length > NOTE_LIMIT) { return refusedFor('note-too-long'); }
    if (ask.closed === null && laneListed(wired, ask.tab, ask.from) === NO) { return refusedFor('unknown-pane'); }
    if (laneListed(wired, ask.tab, ask.to) === NO) { return refusedFor('handoff-refused', textOf('not-a-lane')); }
    if (ask.closed === null && ask.from === ask.to) { return refusedFor('handoff-refused', textOf('source-equals-target')); }
    return planRefusal(wired, ask.to);
}

const rowOf = (deps: CommandDeps, ask: HandoffAskIn): HandoffAskRecord => ({
    id: handoffIdOf(Uint8Array.from(Buffer.from(deps.newId().replaceAll('-', ''), 'hex'))), at: deps.now(), tab: ask.tab, pane: ask.from, toPane: ask.to,
    refresh: ask.isRefreshFirst === YES ? 'refresh-first' : 'as-is', note: ask.note,
    source: ask.closed === null ? { kind: 'live' } : { kind: 'closed', closedAt: ask.closed.closedAt },
});

const INTERNAL: Pick<HandoffResult, 'kind' | 'reason'> = { kind: textOf('failed'), reason: textOf('internal-error') };

interface Taken {
    readonly row: HandoffAskRecord;
    readonly id: NonEmptyText;
    readonly note: WorkNote;
}

async function answered(deps: CommandDeps, wired: Wired, taken: Taken, running: Promise<void>): Promise<void> {
    const { row, id, note } = taken;
    let outcome: AskOutcome = { kind: 'done' };
    try {
        await running;
    } catch (error) {
        deps.daemon.log(textOf(`handoff ${note.tab} ${note.pane}: ${error instanceof Error ? error.message : String(error)}`));
        outcome = { kind: 'failed', reason: 'internal-error' };
    }
    const stored = wired.store.handoffs.handoffAnswer(row.id);
    const result: HandoffResult = stored === null ? { ...INTERNAL, at: deps.now() } : { kind: textOf(stored.kind), reason: stored.reason, at: stored.at };
    amendWork(wired.store.asks, textOf(id), { ...note, result });
    settleWork(wired.store.asks, textOf(id), note, outcome);
    deps.bus.changed('handoff', id);
}

type Handed = ReturnType<DaemonApiPort['handoff']>;

export const makeHandoff: CommandMaker<'handoff'> = (deps) => (given): Handed => {
    const wired = deps.wired();
    const ask: HandoffAskIn = given.closed === null ? { ...given, tab: wired.store.views.tabOf(given.from) ?? given.tab } : given;
    const refusal = refusalOf(wired, ask);
    if (refusal !== null) { return Promise.resolve({ kind: 'refused', reason: refusal.reason, detail: refusal.detail }); }
    const row = rowOf(deps, ask);
    const key = must(parseNonEmptyText(wireIdOf(row.id) ?? ''));
    const note: WorkNote = { kind: 'handoff', tab: ask.tab, pane: ask.from, to: ask.to, origin: null, isJoined: NO, row: null, result: null, at: row.at };
    recordWork(wired.store.asks, textOf(key), note);
    const running = wired.handoffs.take([row]);
    deps.bus.changed('handoff', key);
    void failureLog(deps.daemon.log, textOf(`handoff ${row.id}`), answered(deps, wired, { row, id: key, note }, running));
    const view: HandoffView = { id: row.id, tab: ask.tab, from: ask.from, to: ask.to, state: 'taken', outcome: null, reason: null, createdAt: row.at, updatedAt: row.at, text: null };
    return Promise.resolve({ kind: 'ok', value: view });
};
