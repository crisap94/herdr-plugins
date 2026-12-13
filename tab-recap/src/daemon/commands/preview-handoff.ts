import { textOf, type Text } from '@stateforge-labs/session-ledger';
import { NOTE_LIMIT } from '@stateforge-labs/recap-view';
import { GitWorkplaces } from '@stateforge-labs/workplaces-git';
import { GitWorksite } from '#src/adapters/git/worksite.ts';
import { SystemClock } from '#src/adapters/os/system-clock.ts';
import type { DaemonApiPort, HandoffPreviewAskIn } from '#src/ports/daemon-commands.ts';
import type { HandoffPrintService, PrintAsk } from '#src/ports/handoff-print.ts';
import { EditTally } from '#src/recap/application/edit-tally.ts';
import { PrintedHandoffs, type PrintStore } from '#src/recap/application/handoff-print.ts';
import { NO, YES, type Flag } from '#src/recap/domain/gui-tab-parts.ts';
import { collapsedText } from '#src/recap/domain/text-collapse.ts';
import type { Wired } from '../wired.ts';
import type { CommandDeps, CommandMaker } from './deps.ts';
import { scopeKnown } from './read-compaction.ts';

type Previewed = ReturnType<DaemonApiPort['previewHandoff']>;
type Settled = Awaited<Previewed>;
type Refusal = 'note-too-long' | 'unknown-tab' | 'unknown-pane' | 'handoff-refused' | 'source-unavailable';

const refuse = (reason: Refusal, detail: Text | null = null): Settled => ({ kind: 'refused', reason, detail });

function printerOf(deps: CommandDeps, wired: Wired): HandoffPrintService {
    const { store, transcripts, fleet } = wired;
    const print: PrintStore = { ledger: store.ledger, records: store.records, views: store.views, closures: store.closedLanes, close: (): void => undefined };
    return new PrintedHandoffs({
        openStore: () => print,
        transcripts, worksite: { reader: new GitWorksite(), repo: new GitWorkplaces(new SystemClock()), edits: new EditTally(transcripts) },
        tokens: fleet, target: { status: (pane) => fleet.agents().status(pane) }, closedDays: store.closedDays, now: deps.now,
        flush: (tab, why) => wired.recaps.flush(tab, why), log: (line): void => { deps.daemon.log(line); },
    });
}

const printAskOf = (ask: HandoffPreviewAskIn): PrintAsk => ({ from: ask.from, to: ask.to, note: ask.note, closed: ask.closed === null ? null : { tab: ask.tab, pane: ask.closed.pane, closedAt: ask.closed.closedAt } });

function earlyRefusal(wired: Wired, ask: HandoffPreviewAskIn, isHomeless: Flag): ReturnType<typeof refuse> | null {
    if (scopeKnown(wired, ask.tab) === NO) { return refuse('unknown-tab'); }
    if (ask.note !== null && Array.from(collapsedText(ask.note, 'remove')).length > NOTE_LIMIT) { return refuse('note-too-long'); }
    return isHomeless === YES ? refuse('unknown-pane') : null;
}

export const makePreviewHandoff: CommandMaker<'previewHandoff'> = (deps) => async (given): Previewed => {
    const wired = deps.wired();
    const home = given.closed === null ? wired.store.views.tabOf(given.from) : null;
    const ask: HandoffPreviewAskIn = home === null ? given : { ...given, tab: home };
    const early = earlyRefusal(wired, ask, ask.closed === null && home === null ? YES : NO);
    if (early !== null) { return early; }
    const printed = await printerOf(deps, wired).renderForPrint(printAskOf(ask));
    if (printed.kind === 'text') { return { kind: 'ok', value: { tab: ask.tab, from: ask.from, to: ask.to, text: printed.text, info: printed.info } }; }
    if (printed.kind === 'refused') { return printed.reason === 'source-unavailable' ? refuse('source-unavailable') : refuse('handoff-refused', textOf(printed.reason)); }
    return { kind: 'refused', reason: 'handoff-refused', detail: textOf(printed.reason) };
};
