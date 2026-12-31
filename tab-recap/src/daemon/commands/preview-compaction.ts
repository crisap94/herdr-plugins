import { must, parseText, textOf, type Text } from '@stateforge-labs/session-ledger';
import { NOTE_LIMIT } from '@stateforge-labs/recap-view';
import { compactionPlanner } from '#src/adapters/capability/compaction-plans.ts';
import type { DaemonApiPort } from '#src/ports/daemon-commands.ts';
import { compactPreviewOf } from '#src/recap/application/compact-preview.ts';
import { NO } from '#src/recap/domain/gui-tab-parts.ts';
import { parseAgentKind, type SessionKey, type ScopeId } from '#src/recap/domain/ids.ts';
import { collapsedText } from '#src/recap/domain/text-collapse.ts';
import type { Wired } from '../wired.ts';
import type { CommandMaker } from './deps.ts';
import { scopeKnown } from './read-compaction.ts';

type Previewed = ReturnType<DaemonApiPort['previewCompaction']>;
type Refusal = 'unknown-tab' | 'unknown-pane' | 'note-too-long' | 'unsupported';

const UNKNOWN_KIND: Text = must(parseText('unknown'));

function laneKindOf(wired: Wired, tab: ScopeId, pane: SessionKey): Text {
    const live = wired.router.current.lanes.get(pane)?.agent;
    const listed = wired.store.views.readTab(tab)?.lanes.find((lane) => lane.pane === pane)?.agent;
    const kind = live ?? listed;
    return kind === undefined ? UNKNOWN_KIND : textOf(kind);
}

function unsupportedWhy(wired: Wired, tab: ScopeId, pane: SessionKey): Text | null {
    const kind = laneKindOf(wired, tab, pane);
    if (kind === UNKNOWN_KIND) { return null; }
    const plan = compactionPlanner.forKind(must(parseAgentKind(kind)), textOf(''));
    return plan.kind === 'unsupported' ? plan.why : null;
}

const refuse = (reason: Refusal, detail: Text | null = null): Awaited<Previewed> => ({ kind: 'refused', reason, detail });

export const makePreviewCompaction: CommandMaker<'previewCompaction'> = (deps) => (ask): Previewed => {
    const wired = deps.wired();
    if (scopeKnown(wired, ask.tab) === NO) { return Promise.resolve(refuse('unknown-tab')); }
    const { pane } = ask;
    const note = ask.note ?? must(parseText(''));
    if (Array.from(collapsedText(note, 'remove')).length > NOTE_LIMIT) { return Promise.resolve(refuse('note-too-long')); }
    if (pane === null) { return Promise.resolve(refuse('unknown-pane')); }
    const made = compactPreviewOf({ records: wired.store.records, views: wired.store.views }, ask.tab, pane, note);
    if (made.kind === 'refused') { return Promise.resolve(refuse(made.reason)); }
    const why = unsupportedWhy(wired, ask.tab, pane);
    if (why !== null) { return Promise.resolve(refuse('unsupported', why)); }
    return Promise.resolve({ kind: 'ok', value: { tab: ask.tab, pane, laneKind: laneKindOf(wired, ask.tab, pane), text: made.text } });
};
