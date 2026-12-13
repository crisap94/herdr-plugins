import { AutocompactSweep, countOf, duration, must, parseDirectory, parseText, type Duration, type BriefRetention, type Clock, type Directory, type Engine, type Instant, type LedgerEvent, type NonEmptyText, type SafePointWatch, type Text, type TranscriptRegistry, type Workplaces } from '@stateforge-labs/session-ledger';
import { join } from 'node:path';
import { daemonTranscriptRegistry } from '#src/adapters/transcripts/registry.ts';
import { sessionOfForKind } from '#src/adapters/herdr/session-registry.ts';
import type { Store } from '#src/adapters/db/database.ts';
import { scopedStore } from '#src/adapters/db/scoped-reads.ts';
import type { Fleet } from '#src/ports/fleet.ts';
import type { RecapHostName } from '#src/ports/recap-host.ts';
import type { HarnessDirectory } from '#src/ports/harnesses.ts';
import type { ModelLister } from '#src/ports/model-lists.ts';
import { SYSTEM_CLOCK, type Timers } from '#src/ports/timers.ts';
import type { HostRouter } from './host-router.ts';
import type { HostSockets } from './host-sockets.ts';
import type { HarnessRuntime } from '#src/adapters/harness/library.ts';
import type { Pause, ProcessTable } from '#src/adapters/os/process-table.ts';
import { CatalogueWindows } from '#src/adapters/capability/catalogue.ts';
import { agentWindows } from '#src/adapters/capability/context-window.ts';
import { systemCompactLimits } from '#src/adapters/capability/compact-limits.ts';
import type { Compaction } from '#src/recap/application/compaction.ts';
import { LaneContexts } from '#src/recap/application/lane-contexts.ts';
import { LaneClaims } from '#src/recap/application/lane-claims.ts';
import { wireHandoffs, type HandoffRunner } from './handoff.ts';
import { handoffExchangeOf } from './handoff-exchange-wiring.ts';
import { LaneRecent } from '#src/recap/application/lane-recent.ts';
import { LaneWebs } from '#src/recap/application/lane-webs.ts';
import type { Sharing } from '#src/recap/application/dispatch.ts';
import { hostInformerOf, type Box } from './dispatch-parts.ts';
import { SettleHub } from '#src/recap/application/settle-hub.ts';
import { laneTurns, parseStatusPush } from './lane-turns.ts';
import type { Informer } from '#src/recap/application/informer.ts';
import { enabledOf, type Board, type Enabled } from '#src/recap/domain/board.ts';
import type { Presence } from '#src/recap/domain/presence.ts';
import type { Pid } from '#src/recap/domain/pid.ts';
import type { FsPath } from '#src/recap/domain/fs-path.ts';
import type { TabRecaps } from '#src/engine/tab-recaps.ts';
import { wireEngine } from './engine-wire.ts';
import type { Viewers } from './view/viewers.ts';
import { onBeatOf } from './follow-board.ts';
import { parseSwitch, taps, type Line, type StatusEvent, type Taps } from './slots.ts';
import { Backends } from './backends.ts';
import { candidatesOf, wireAutocompact } from './autocompact.ts';
import { wireCompaction } from './compaction.ts';
import { createPreCompacts, type PreCompacts } from '#src/adapters/hooks/pre-compacts.ts';
import { settingGetOf, type Config, type SettingReader } from './config.ts';
import { capabilityOf, type LaneTokenFacts } from '#src/recap/domain/lane-tokens.ts';
import { curationOf } from './curate.ts';
import { InputRetention } from '#src/recap/application/input-retention.ts';
import { CompactRequestQueue } from '#src/recap/application/compact-requests.ts';
import { EventStream } from '#src/recap/application/lane-events.ts';
import { PaneTypingLease } from '#src/recap/application/typing-lease.ts';
import { LaneTokenPublisher } from '#src/recap/application/lane-tokens.ts';
import { factsOf } from '#src/recap/application/lane-facts.ts';
import type { HerdrEvents } from '#src/recap/domain/herdr-events.ts';
import type { HandoffRequests } from '#src/recap/domain/handoff-requests.ts';
import type { HandoffAskRecord } from '#src/ports/requests.ts';
import type { TokenValue } from '@stateforge-labs/herdr-sdk/pane-tokens';
import { routePaneTokens, wireWorktrees, type Worktrees } from './worktrees.ts';
import { wireProposals } from './proposals.ts';
import type { Proposals } from '#src/ports/agent-tools.ts';

export type ExitCode = 0 | 1;
export type Unsubscribe = () => void;
export type DaemonLog = (line: Text) => void;
export type Logger = (line: Text | Line | NonEmptyText) => void;

export interface SignalSource {
    onStop(stop: () => void): Unsubscribe;
    onKill(kill: () => void): Unsubscribe;
}

export interface DaemonDeps {
    readonly env: SettingReader;
    readonly config: Config;
    readonly home: FsPath;
    readonly self: Pid;
    readonly processes: ProcessTable;
    readonly pause: Pause;
    readonly clock: Clock;
    readonly timers: Timers;
    readonly desktopTimers?: Timers;
    readonly startedAt: Instant;
    readonly signals: SignalSource;
    readonly exit: (code: ExitCode) => void;
    readonly log: DaemonLog;
    readonly runtime: HarnessRuntime;
    readonly harnesses: HarnessDirectory;
    readonly repos: Workplaces;
    readonly sockets: (root: Directory) => HostSockets;
    readonly models?: ModelLister;
}

export interface Shared {
    readonly router: HostRouter;
    readonly storeHost: RecapHostName;
    readonly viewers: Viewers;
    readonly autocompact: SafePointWatch;
    readonly fleet: Fleet;
    readonly backends: Backends;
    readonly store: Store;
    readonly compaction: Compaction;
    readonly claims: LaneClaims;
    readonly retention: InputRetention;
    readonly sweep: AutocompactSweep;
    readonly laneTokens: LaneTokenPublisher;
    readonly answers: CompactRequestQueue;
    readonly events: EventStream;
    readonly handoffs: HandoffRunner;
    readonly worktrees: Worktrees;
    readonly engine: Engine;
    readonly recaps: TabRecaps;
    readonly transcripts: TranscriptRegistry;
    readonly clock: Clock;
    readonly preCompacts: PreCompacts;
    readonly statuses: (listener: (event: StatusEvent) => void) => () => void;
    readonly ledger: (listener: (event: LedgerEvent) => void) => () => void;
    readonly informerFor: (fleet: Fleet, view: Store) => Informer;
    readonly proposals: Proposals | null;
}

export interface Wiring {
    readonly deps: DaemonDeps;
    readonly root: Directory;
    readonly router: HostRouter;
    readonly store: Store;
    readonly storeHost: RecapHostName;
    readonly log: Logger;
}

export const claudeHomeOf = (home: FsPath): Directory | null => { const parsed = parseDirectory(join(home, '.claude')); return parsed.kind === 'ok' ? parsed.value : null; };

interface Basics {
    readonly now: () => Instant;
    readonly sleep: (wait: Duration) => Promise<void>;
    readonly enabled: () => Presence;
    readonly statusTaps: Taps<StatusEvent>;
    readonly ledgerTaps: Taps<LedgerEvent>;
    readonly preCompacts: PreCompacts;
    readonly events: EventStream;
    readonly backends: Backends;
    readonly transcripts: TranscriptRegistry;
    readonly board: () => Board;
    readonly agentTools: Presence;
}

function basicsOf({ deps, root, router, log }: Wiring): Basics {
    const { fleet } = router;
    const enabled = (): Presence => deps.config.herdrEventsPresence();
    return {
        now: (): Instant => deps.clock.now(), sleep: (wait: Duration): Promise<void> => deps.timers.sleep(wait), enabled,
        statusTaps: taps<StatusEvent>(log), ledgerTaps: taps<LedgerEvent>(log), preCompacts: createPreCompacts(),
        events: new EventStream({ tokens: fleet, workspaces: fleet, enabled, startedAt: deps.startedAt, log }),
        backends: new Backends(root, { herdr: fleet, path: deps.harnesses }, fleet, log, deps.runtime),
        transcripts: daemonTranscriptRegistry(fleet, (agent): Presence => deps.config.screenWanted(agent)), board: (): Board => router.current,
        agentTools: parseSwitch(settingGetOf(deps.config)('TAB_RECAP_AGENT_TOOLS')) === 'on' ? 'present' : 'absent',
    };
}

async function takeLogged(log: Logger, runner: HandoffRunner | null, row: HandoffAskRecord): Promise<void> {
    try {
        await runner?.take([row]);
    } catch (error) {
        log(must(parseText(`handoff exchange: ${error instanceof Error ? error.message : String(error)}`)));
    }
}

export function wire(wiring: Wiring): Shared {
    const { deps, router, store, storeHost, log } = wiring;
    const { fleet, session } = router;
    const { clock, config, repos } = deps;
    const { now, sleep, enabled, statusTaps, ledgerTaps, preCompacts, events, backends, transcripts, board, agentTools } = basicsOf(wiring);
    const curation = curationOf({ store, curator: () => backends.curator(), transcripts, clock, log });
    const shared: Pick<Box, 'autocompact'> & { handoffs: ReturnType<typeof wireHandoffs> | null } = { autocompact: null, handoffs: null };
    const { engine, recaps, viewers } = wireEngine({ store, backends, transcripts, clock, repos, curation, events, board, ledger: ledgerTaps.emit, log, agentTools: (): Enabled => enabledOf(agentTools === 'present') });
    const worktrees = wireWorktrees(store, log);
    const scoped = scopedStore(store);
    const answers = new CompactRequestQueue({ enabled, board, requests: store.requests, asks: store.asks, tokens: fleet, now, log });
    const exchange = handoffExchangeOf({ store, start: (row: HandoffAskRecord): void => { queueMicrotask(() => { void takeLogged(log, shared.handoffs, row); }); }, tokens: fleet, events, board, sharing: (): HerdrEvents => config.loadSettings().herdrEvents, requests: (): HandoffRequests => config.loadSettings().handoffRequests, log });
    const hub = new SettleHub({ agents: fleet.agents(), listening: (): Presence => router.listening, pause: (ms): Promise<void> => sleep(duration(ms)), now: (): Instant => SYSTEM_CLOCK.now() });
    const webs = new LaneWebs(repos);
    const contexts = new LaneContexts(transcripts, agentWindows(new CatalogueWindows()), systemCompactLimits(deps.home), () => { const size = config.loadSettings().compaction.window; return size === null ? null : countOf(size); });
    const laneTokens = new LaneTokenPublisher({ tokens: fleet, enabled, board, facts: (lane): LaneTokenFacts => factsOf(lane, { contexts, records: scoped.records, ledger: scoped.ledger }), capability: (): TokenValue => capabilityOf((setting) => config.switchOn(setting)), now, log, events });
    const turns = laneTurns({ hub, compactions: store.compactions, board, now, statused: statusTaps.emit });
    const informerFor = hostInformerOf({
        shared: { recaps, transcripts, webs, contexts, events, sharing: (): Sharing => (enabled() === 'present' ? 'on' : 'off') },
        clock, hooks: { onStatus: parseStatusPush.bind(undefined, turns), onPaneTokens: routePaneTokens(worktrees, answers, exchange), sessionIdentity: sessionOfForKind },
        beat: (current: () => Board) => onBeatOf((): void => { worktrees.registry.beat(router.current); }, recaps, current, config.loadSettings().pacing), autocompact: () => shared.autocompact, reported: (pane, seenBy): void => { router.sawPane(pane, seenBy); },
    }, log);
    const informer = router.board;
    const recent = new LaneRecent(transcripts, session);
    const claims = new LaneClaims();
    const proposals = wireProposals({
        store, reviewer: () => backends.reviewer(), board, recent, clock, timers: deps.timers, on: () => agentTools, log,
        republish: (tab) => { const view = store.views.readTab(tab); if (view !== null) { store.views.writeTab(view); } },
    });
    const autocompact = (shared.autocompact = wireAutocompact({ store: scoped, transcripts, contexts, recent, recaps, informer, decider: () => backends.decider(), log, events, claims }));
    const compaction = wireCompaction({
        fleet, records: scoped.records, boundaries: store.boundaries, ledger: scoped.ledger, compactions: store.compactions, settling: hub, webs, recaps, informer, log,
        briefs: () => backends.brief(), recent, coverageDecider: () => backends.coverageDecider(), decisions: store.decisions, checkedBriefs: store.autocompactBriefs, answers, asks: store.asks, events, claims, preCompacts,
        typing: new PaneTypingLease({ tokens: fleet, panes: fleet, now, pause: sleep, log }),
    });
    const handoffs = (shared.handoffs = wireHandoffs({ store: scoped, fleet, transcripts, repos, claims, recaps, board, mirror: exchange.mirror, pause: sleep, log, time: { clock, timers: deps.timers } }));
    return {
        proposals, router, storeHost, informerFor, fleet, backends, store, engine, recaps, transcripts, clock, viewers, autocompact, preCompacts, statuses: statusTaps.tap, ledger: ledgerTaps.tap, compaction, laneTokens, answers, events, worktrees, handoffs, claims,
        retention: new InputRetention({ inputs: store.inputs, briefs: store.autocompactBriefs, clock, days: () => config.loadSettings().keepInputDays, briefRetention: (): BriefRetention => config.loadSettings().keepBrief, log }),
        sweep: new AutocompactSweep({ candidates: () => candidatesOf(informer.current, log), autocompact: (): SafePointWatch | null => shared.autocompact, log }),
    };
}
