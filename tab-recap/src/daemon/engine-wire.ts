import { parseRestoreText, type Count, type EnginePort, type LedgerEvent, type RestoreText } from '@stateforge-labs/session-ledger';
import { pluginEngine } from '#src/engine/engine-adapter.ts';
import { inProcessEnginePort } from '#src/engine/engine-port.ts';
import { tabRecaps, type TabRecaps } from '#src/engine/tab-recaps.ts';
import type { LegacyRecapWritten as RecapWritten } from '@stateforge-labs/session-ledger';
import { recapWritten, type EventStream } from '#src/recap/application/lane-events.ts';
import type { Curating } from '@stateforge-labs/session-ledger';
import type { Store } from '#src/adapters/db/database.ts';
import { mintFactId } from '#src/adapters/db/ledger-rows.ts';
import type { Clock } from '@stateforge-labs/session-ledger';
import type { LegacyEnumerator as Enumerator } from '@stateforge-labs/session-ledger';
import type { LegacyWriter as Writer } from '@stateforge-labs/session-ledger';
import type { TranscriptRegistry } from '@stateforge-labs/session-ledger';
import type { CloseEvidence, Pipeline } from '@stateforge-labs/session-ledger';
import type { Debounce } from '@stateforge-labs/session-ledger';
import type { Pacing } from '@stateforge-labs/session-ledger';
import { viewersOf, visibleOf, type Viewers } from './view/viewers.ts';
import type { WriterView } from '@stateforge-labs/session-ledger';
import { enabledOf, lanesOf, type Board, type Enabled } from '#src/recap/domain/board.ts';
import { parseTabId } from '#src/recap/domain/ids.ts';
import type { Backends } from './backends.ts';
import { loadSettings } from './config.ts';
import { brand, type Brand } from '@stateforge-labs/session-ledger';
import { checkedLedger, checkedRecords } from '#src/ports/guarded-reads.ts';
import { FORBIDDEN_PATTERNS } from '#src/recap/domain/forbidden-words.ts';
import { byteBudgetOf, countOf, restoreTextOf } from '@stateforge-labs/session-ledger';
import { HOOK_LIMITS } from '#src/wire/hooks/contract.ts';
import { must } from '@stateforge-labs/session-ledger';
import { parseText, type Text } from '@stateforge-labs/session-ledger';
import { FlooredRegistry } from '#src/adapters/transcripts/floored.ts';
import { scopedRecaps, scopedVisible } from '#src/engine/scoped-recaps.ts';
import { DisplayedWriter } from '#src/adapters/job/scope-display.ts';
import { scopeKindOf, type ScopeBook, type SessionScopes } from '#src/ports/session-scopes.ts';
import { restoreIdsOf } from '#src/recap/application/agent-restore-ids.ts';

type EngineLog = Parameters<typeof pluginEngine>[0]['environment']['log'];
type EngineRepos = Parameters<typeof pluginEngine>[0]['environment']['repos'];
type KeepInput = Brand<boolean, 'KeepInput'>;

function parseRecapLanguage(): Text {
    return must(parseText(loadSettings().recapLanguage));
}

function parseKeepInput(): KeepInput {
    return brand<boolean, 'KeepInput'>(loadSettings().keepInputDays > 0);
}

export interface EngineParts {
    readonly store: Store;
    readonly backends: Pick<Backends, 'summarizer' | 'enumerator'>;
    readonly transcripts: TranscriptRegistry;
    readonly clock: Clock;
    readonly repos: EngineRepos;
    readonly curation: Curating;
    readonly events: EventStream;
    readonly board: () => Board;
    readonly ledger: (event: LedgerEvent) => void;
    readonly log: EngineLog;
    readonly agentTools?: () => Enabled;
}

export interface WiredEngine {
    readonly engine: EnginePort;
    readonly recaps: TabRecaps;
    readonly viewers: Viewers;
}

function ranRun(events: EventStream, board: () => Board, book: ScopeBook, event: RecapWritten): void {
    const lanes = scopeKindOf(event.scope) === 'view' ? lanesOf(board(), event.scope) : book.viewsOf(event.scope).flatMap((held) => lanesOf(board(), held.view).filter((lane) => lane.pane === held.pane));
    recapWritten(events, lanes, event.cause);
}

function scopesOf(book: ScopeBook, log: EngineLog): SessionScopes {
    const { sessionScopes, sessionShare } = loadSettings();
    const on = sessionScopes === 'on' && sessionShare === 'on';
    if (sessionScopes === 'on') {
        log(on ? 'session scopes: on' : 'session scopes: off, because TAB_RECAP_SESSION_SHARE=off');
    }
    if (on) {
        book.enable();
    }
    return on ? 'on' : 'off';
}

export function wireEngine({ store, backends, transcripts, clock, repos, curation, events, board, ledger, log, agentTools = (): Enabled => enabledOf(false) }: EngineParts): WiredEngine {
    if (loadSettings().engine === 'remote') {
        throw new Error('TAB_RECAP_ENGINE=remote is not available yet (requires the engine service)');
    }
    const viewers = viewersOf();
    const scopes = scopesOf(store.scopes, log);
    const summarizer = (): Writer => (scopes === 'on' ? new DisplayedWriter(backends.summarizer(), store.scopes) : backends.summarizer());
    const engine = inProcessEnginePort(pluginEngine({
        source: { transcripts: new FlooredRegistry(transcripts, store.floors, loadSettings, clock) },
        store: { records: checkedRecords(store.records), ledger: checkedLedger(store.ledger) },
        environment: { clock, log, repos, mint: mintFactId },
        models: { summarizer, enumerator: (): Enumerator | null => backends.enumerator() },
        settings: {
            language: parseRecapLanguage,
            keepInput: parseKeepInput,
            pipeline: (): Pipeline => loadSettings().pipeline,
            closeEvidence: (): CloseEvidence => loadSettings().writerCloseEvidence,
            writerView: (): WriterView => loadSettings().writerView,
            debounce: (): Debounce => loadSettings().recapDebounce,
            pacing: (): Pacing => loadSettings().pacing,
            visible: scopedVisible(visibleOf(board, viewers), store.scopes),
        },
        restore: {
            bytes: (): Count => countOf(HOOK_LIMITS.contextBytes),
            render: (facts): RestoreText => must(parseRestoreText(restoreTextOf(facts, byteBudgetOf(countOf(HOOK_LIMITS.contextBytes)), FORBIDDEN_PATTERNS, agentTools() ? restoreIdsOf(facts) : null))),
        },
        curate: curation.request,
        afterRun: curation.afterRun,
    }));
    engine.subscribe((event): void => {
        if (event.kind === 'recap-written') {
            ranRun(events, board, store.scopes, { scope: must(parseTabId(event.scope)), turns: event.turns, boundary: event.boundary, ...(event.cause === undefined ? {} : { cause: must(parseText(event.cause)) }) });
        }
        ledger(event);
    });
    return { engine, recaps: scopes === 'on' ? scopedRecaps(engine, store.scopes) : tabRecaps(engine), viewers };
}
