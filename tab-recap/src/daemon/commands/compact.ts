import { isUnknown, parseText, must, textOf, unknown, type Text } from '@stateforge-labs/session-ledger';
import { NOTE_LIMIT } from '@stateforge-labs/recap-view';
import { ACTIVE } from '@stateforge-labs/session-ledger';
import type { CompactionAskIn, CompactionStarted, CompactionView, DaemonApiPort } from '#src/ports/daemon-commands.ts';
import { takeOfferedAnswer } from '#src/recap/application/compact-requests.ts';
import { targetsOf } from '#src/recap/application/compaction-targets.ts';
import { compactPreviewOf } from '#src/recap/application/compact-preview.ts';
import { lanesOf } from '#src/recap/domain/board.ts';
import { NO, YES, type Flag } from '#src/recap/domain/gui-tab-parts.ts';
import { parseCompactionId, type ScopeId, type SessionKey } from '#src/recap/domain/ids.ts';
import { collapsedText } from '#src/recap/domain/text-collapse.ts';
import type { CompactAsk } from '#src/ports/requests.ts';
import type { Wired } from '../wired.ts';
import { failureLog } from '../daemon-stop.ts';
import type { CommandDeps, CommandMaker } from './deps.ts';
import { tabKnown } from './refresh.ts';

type Refusal = 'note-too-long' | 'unknown-tab' | 'unknown-pane' | 'not-a-lane';
type Started = ReturnType<DaemonApiPort['compact']>;

const tooLong = (ask: CompactionAskIn): Flag => (ask.note !== null && Array.from(collapsedText(ask.note, 'remove')).length > NOTE_LIMIT ? YES : NO);

function refusalOf(wired: Wired, ask: CompactionAskIn): Refusal | null {
    if (ask.origin !== 'operator') { return null; }
    if (tabKnown(wired, ask.tab) === NO) { return 'unknown-tab'; }
    if (ask.pane === null) { return tooLong(ask) === YES ? 'note-too-long' : null; }
    const preview = compactPreviewOf({ records: wired.store.records, views: wired.store.views }, ask.tab, ask.pane, ask.note ?? must(parseText('')));
    if (preview.kind === 'refused') { return preview.reason; }
    return wired.router.current.lanes.has(ask.pane) ? null : 'not-a-lane';
}

const isActive = (wired: Wired, tab: ScopeId, pane: SessionKey): Flag => (wired.store.compactions.shownFor(tab).some((record) => record.pane === pane && ACTIVE.has(record.stage)) ? YES : NO);

function viewOf(deps: CommandDeps, ask: CompactionAskIn, pane: SessionKey, joined: Flag, id: Text): CompactionView | null {
    const parsed = parseCompactionId(id);
    if (parsed.kind !== 'ok') { return null; }
    const at = deps.now();
    return { id: parsed.value, tab: ask.tab, pane, origin: ask.origin, stage: joined === YES ? 'joined' : 'queued', reason: null, createdAt: at, updatedAt: at, text: textOf(joined === YES ? 'joined the compaction running on this lane' : 'compaction queued') };
}

async function panesOf(deps: CommandDeps, wired: Wired, ask: CompactionAskIn): Promise<readonly SessionKey[]> {
    if (ask.pane !== null) { return [ask.pane]; }
    const layout = await wired.fleet.layout(ask.tab);
    const focused = isUnknown(layout) ? null : layout.focused;
    const lanes = lanesOf(wired.router.current, ask.tab);
    return targetsOf(lanes, deps.daemon.deps.config.loadSettings().compaction.target, { pane: null, focused }).map((lane) => lane.pane);
}

function startOne(deps: CommandDeps, wired: Wired, ask: CompactionAskIn, pane: SessionKey, offered: Text | null): CompactionView | null {
    const id = textOf(deps.newId());
    const joined = isActive(wired, ask.tab, pane);
    const base: CompactAsk = { tab: ask.tab, pane, note: ask.note === null || ask.note === '' ? null : ask.note, origin: ask.origin };
    const request: CompactAsk = offered === null ? base : { ...base, answer: offered };
    void failureLog(deps.daemon.log, textOf(`compaction ${ask.tab} ${pane}`), wired.compaction.run(request));
    return viewOf(deps, ask, pane, joined, id);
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
    if (refusal !== null) { return { kind: 'refused', reason: refusal, detail: null }; }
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
