import { isUnknown, parseNonEmptyText, parseText, must, textOf, unknown, type NonEmptyText, type Text } from '@stateforge-labs/session-ledger';
import { NOTE_LIMIT } from '@stateforge-labs/recap-view';
import { ACTIVE } from '@stateforge-labs/session-ledger';
import { compactionPlanner } from '#src/adapters/capability/compaction-plans.ts';
import { COMPACT_FAILURES } from '#src/protocol/exchanges/compact.ts';
import type { CompactionAskIn, CompactionStarted, CompactionView, DaemonApiPort } from '#src/ports/daemon-commands.ts';
import { takeOfferedAnswer } from '#src/recap/application/compact-requests.ts';
import { targetsOf } from '#src/recap/application/compaction-targets.ts';
import { compactPreviewOf } from '#src/recap/application/compact-preview.ts';
import type { AskOutcome } from '#src/recap/domain/ask-outcome.ts';
import { lanesOf } from '#src/recap/domain/board.ts';
import { NO, YES, type Flag } from '#src/recap/domain/gui-tab-parts.ts';
import { parseCompactionId, type ScopeId, type SessionKey } from '#src/recap/domain/ids.ts';
import { collapsedText } from '#src/recap/domain/text-collapse.ts';
import type { CompactionRow } from '#src/ports/compaction-records.ts';
import type { CompactAsk } from '#src/ports/requests.ts';
import type { Wired } from '../wired.ts';
import { failureLog } from '../daemon-stop.ts';
import type { CommandDeps, CommandMaker } from './deps.ts';
import { amendWork, API_EXCHANGE, outcomeOfRow, parseWorkNote, recordWork, rowAnswerOf, rowFor, scopeKnown, settleWork, type WorkNote } from './read-compaction.ts';

type Refusal = 'note-too-long' | 'unknown-tab' | 'unknown-pane' | 'not-a-lane' | 'unsupported';
type Started = ReturnType<DaemonApiPort['compact']>;
interface Refused { readonly reason: Refusal; readonly detail: Text | null }

const refusedFor = (reason: Refusal, detail: Text | null = null): Refused => ({ reason, detail });

const tooLong = (ask: CompactionAskIn): Flag => (ask.note !== null && Array.from(collapsedText(ask.note, 'remove')).length > NOTE_LIMIT ? YES : NO);

function unsupportedWhy(wired: Wired, pane: SessionKey): Text | null {
    const agent = wired.router.current.lanes.get(pane)?.agent;
    const plan = agent === undefined ? null : compactionPlanner.forKind(agent, textOf(''));
    return plan !== null && plan.kind === 'unsupported' ? plan.why : null;
}

function refusalOf(wired: Wired, ask: CompactionAskIn): Refused | null {
    if (ask.origin !== 'operator') { return null; }
    if (scopeKnown(wired, ask.tab) === NO) { return refusedFor('unknown-tab'); }
    if (ask.pane === null) { return tooLong(ask) === YES ? refusedFor('note-too-long') : null; }
    const preview = compactPreviewOf({ records: wired.store.records, views: wired.store.views }, ask.tab, ask.pane, ask.note ?? must(parseText('')));
    if (preview.kind === 'refused') { return refusedFor(preview.reason); }
    if (!wired.router.current.lanes.has(ask.pane)) { return refusedFor('not-a-lane'); }
    const why = unsupportedWhy(wired, ask.pane);
    return why === null || ask.keepsUnsupported === YES ? null : refusedFor('unsupported', why);
}

const activeRow = (wired: Wired, tab: ScopeId, pane: SessionKey): CompactionRow | null => wired.store.compactions.shownFor(tab).find((record) => record.pane === pane && ACTIVE.has(record.stage)) ?? null;

function viewOf(ask: CompactionAskIn, pane: SessionKey, note: WorkNote, id: Text): CompactionView | null {
    const parsed = parseCompactionId(id);
    if (parsed.kind !== 'ok') { return null; }
    const joined = note.isJoined === YES;
    return { id: parsed.value, tab: ask.tab, pane, origin: ask.origin, stage: joined ? 'joined' : 'queued', reason: null, createdAt: note.at, updatedAt: note.at, text: textOf(joined ? 'joined the compaction running on this lane' : 'compaction queued') };
}

async function panesOf(deps: CommandDeps, wired: Wired, ask: CompactionAskIn): Promise<readonly SessionKey[]> {
    if (ask.pane !== null) { return [ask.pane]; }
    const layout = await wired.fleet.layout(ask.tab);
    const focused = isUnknown(layout) ? null : layout.focused;
    const lanes = lanesOf(wired.router.current, ask.tab);
    return targetsOf(lanes, deps.daemon.deps.config.loadSettings().compaction.target, { pane: null, focused }).map((lane) => lane.pane);
}

async function ended(deps: CommandDeps, wired: Wired, id: NonEmptyText, note: WorkNote, running: Promise<void>): Promise<void> {
    let outcome: AskOutcome | null = null;
    try {
        await running;
        outcome = afterFlow(deps, wired, id, note);
    } catch (error) {
        deps.daemon.log(textOf(`compaction ${note.tab} ${note.pane}: ${error instanceof Error ? error.message : String(error)}`));
        outcome = { kind: 'failed', reason: COMPACT_FAILURES.error };
    }
    if (outcome !== null) { settleWork(wired.store.asks, textOf(id), note, outcome); }
    deps.bus.changed('compaction', id);
}

function afterFlow(deps: CommandDeps, wired: Wired, id: NonEmptyText, note: WorkNote): AskOutcome | null {
    const own = rowFor(wired, textOf(id), { ...note, isJoined: NO });
    if (own !== null) { return outcomeOfRow(own); }
    if (note.isJoined === NO) {
        const shared = activeRow(wired, note.tab, note.pane);
        amendWork(wired.store.asks, textOf(id), { ...note, isJoined: YES, row: shared === null ? null : textOf(shared.id) });
        settleJoined(deps, wired, note.pane);
    }
    return null;
}

function settleJoined(deps: CommandDeps, wired: Wired, pane: SessionKey): void {
    for (const entry of wired.store.asks.unfinished()) {
        const note = entry.exchange === API_EXCHANGE && entry.pane === pane && entry.ref !== null ? parseWorkNote(entry.ref) : null;
        if (note === null || note.kind !== 'compaction' || note.isJoined !== YES) { continue; }
        const row = rowFor(wired, note.id, note);
        const running = row === null ? wired.claims.kindOf(pane) === 'compaction' : row.finishedAt === null;
        if (running) { continue; }
        settleWork(wired.store.asks, note.id, note, outcomeOfRow(row));
        deps.bus.changed('compaction', must(parseNonEmptyText(note.id)));
    }
}

function noteFor(deps: CommandDeps, wired: Wired, ask: CompactionAskIn, pane: SessionKey): WorkNote {
    const shared = activeRow(wired, ask.tab, pane);
    const isJoined = wired.claims.kindOf(pane) === 'compaction' ? YES : NO;
    return { kind: 'compaction', tab: ask.tab, pane, to: null, origin: ask.origin, isJoined, row: shared === null ? null : textOf(shared.id), result: null, at: deps.now() };
}

function requestFor(ask: CompactionAskIn, pane: SessionKey, answer: Text | null): CompactAsk {
    const base: CompactAsk = { tab: ask.tab, pane, note: ask.note === null || ask.note === '' ? null : ask.note, origin: ask.origin };
    return answer === null ? base : { ...base, answer };
}

function startOne(deps: CommandDeps, wired: Wired, ask: CompactionAskIn, pane: SessionKey, offered: Text | null): CompactionView | null {
    const id = deps.newId();
    const note = noteFor(deps, wired, ask, pane);
    const tracked = ask.origin === 'operator';
    const request = requestFor(ask, pane, tracked ? rowAnswerOf(textOf(id)) : offered);
    if (tracked) { recordWork(wired.store.asks, textOf(id), note); }
    const running = wired.compaction.run(request);
    const settling = note.isJoined === YES ? running : running.finally(() => { settleJoined(deps, wired, pane); });
    void failureLog(deps.daemon.log, textOf(`compaction ${ask.tab} ${pane}`), tracked ? ended(deps, wired, id, note, settling) : settling);
    return viewOf(ask, pane, note, textOf(id));
}

function nothingToCompact(deps: CommandDeps, wired: Wired, ask: CompactionAskIn): Awaited<Started> {
    const request: CompactAsk = { tab: ask.tab, pane: null, note: ask.note === null || ask.note === '' ? null : ask.note, origin: ask.origin };
    void failureLog(deps.daemon.log, textOf(`compaction ${ask.tab} no lane`), wired.compaction.run(request));
    return { kind: 'ok', value: { compactions: [], isAskingNote: NO, text: textOf('no lane to compact') } };
}

const asksNote = (deps: CommandDeps, ask: CompactionAskIn): Flag => (ask.origin === 'operator' && ask.note === null && deps.daemon.deps.config.loadSettings().compactNote === 'ask' ? YES : NO);

export const makeCompact: CommandMaker<'compact'> = (deps) => async (ask): Started => {
    const wired = deps.wired();
    const refusal = refusalOf(wired, ask);
    if (refusal !== null) { return { kind: 'refused', reason: refusal.reason, detail: refusal.detail }; }
    if (asksNote(deps, ask) === YES) {
        const asked = await wired.fleet.agents().askNote(ask.tab, ask.pane);
        const started: CompactionStarted = { compactions: [], isAskingNote: YES, text: textOf('asking for a note') };
        return isUnknown(asked) ? asked : { kind: 'ok', value: started };
    }
    const offered = ask.origin === 'request' && ask.pane !== null ? takeOfferedAnswer(ask.pane) : null;
    const panes = await panesOf(deps, wired, ask);
    if (panes.length === 0) { return nothingToCompact(deps, wired, ask); }
    const views = panes.map((pane) => startOne(deps, wired, ask, pane, offered));
    if (views.some((view) => view === null)) { return unknown({ why: 'not-found', what: textOf('compaction id') }); }
    return { kind: 'ok', value: { compactions: views.flatMap((view) => (view === null ? [] : [view])), isAskingNote: NO, text: textOf(`${views.length} compaction(s) queued`) } };
};
