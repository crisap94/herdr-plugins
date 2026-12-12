import { knownOr } from '#src/ports/guarded-reads.ts';
import type { TabRecaps } from '#src/engine/tab-recaps.ts';
import { SafePointWatch, type Waiting } from '@stateforge-labs/session-ledger';
import { ACTIVE } from '@stateforge-labs/session-ledger';
import type { Informer } from '#src/recap/application/informer.ts';
import type { LaneContexts } from '#src/recap/application/lane-contexts.ts';
import type { LaneClaims } from '#src/recap/application/lane-claims.ts';
import type { LaneRecent } from '#src/recap/application/lane-recent.ts';
import { lanesOf, type Board } from '#src/recap/domain/board.ts';
import { type ScopeId, type SessionKey, parsePaneId, parseTabId } from '#src/recap/domain/ids.ts';
import type { FollowedSession } from '#src/recap/domain/lane.ts';
import { READY } from '#src/recap/domain/status.ts';
import { parseSessionStatusAtDecision } from '@stateforge-labs/session-ledger';
import { parseHarnessKind, parseScopeId, parseSessionKey } from '@stateforge-labs/session-ledger';
import type { Candidate, CompactionActivity, RecapReadiness, SafePointEvent, SessionSignals } from '@stateforge-labs/session-ledger/compaction-timing';
import { flightReason, unreadable, type Observed } from '@stateforge-labs/session-ledger';
import { instant, type Clock } from '@stateforge-labs/session-ledger';
import type { CompactionAskIn, DaemonCommands } from '#src/ports/daemon-commands.ts';
import { SYSTEM_CLOCK } from '#src/ports/timers.ts';
import { must } from '@stateforge-labs/session-ledger';
import { parseText, type Text, textOf } from '@stateforge-labs/session-ledger';
import { hasRecap } from '@stateforge-labs/session-ledger';
import type { DeciderPort } from '@stateforge-labs/session-ledger';
import type { CompactTuning } from '@stateforge-labs/session-ledger';
import type { Store } from '#src/adapters/db/database.ts';
import { scopedStore } from '#src/adapters/db/scoped-reads.ts';
import { refreshVia } from './refresh-status.ts';
import type { LaneEvents } from '#src/recap/application/lane-events.ts';
import { awaitingOf } from '#src/recap/domain/coordination.ts';
import { readPaneTokens } from '#src/adapters/herdr/snapshot-reading.ts';
import { loadSettings, type Settings } from './config.ts';
import type { TranscriptRegistry } from '@stateforge-labs/session-ledger';
import { TranscriptInFlight } from '#src/adapters/transcripts/in-flight.ts';
import { flightOf } from '#src/recap/application/in-flight.ts';

export async function awaitingPane(pane: SessionKey): Promise<Waiting> {
    const found = await readPaneTokens(pane);
    if (found.kind !== 'tokens') return found;
    const value = awaitingOf(found.tokens);
    return value === null ? { kind: 'clear' } : { kind: 'waiting', value: must(parseText(value)) };
}

interface AutocompactParts {
    readonly config?: () => Settings;
    readonly awaiting?: (pane: SessionKey) => Promise<Waiting>;
    readonly store: Store;
    readonly transcripts: TranscriptRegistry;
    readonly contexts: LaneContexts;
    readonly recent: LaneRecent;
    readonly recaps: Pick<TabRecaps, 'refresh' | 'flush'>;
    readonly informer: Informer;
    readonly decider: () => DeciderPort | null;
    readonly events: LaneEvents;
    readonly claims: LaneClaims;
    readonly clock?: Clock;
    log(line: Text): void;
}

const lanesBehind = new WeakMap<Candidate, FollowedSession>();

export function candidateOf(lane: FollowedSession): Candidate | null {
    const scope = parseScopeId(lane.tab);
    const key = parseSessionKey(lane.pane);
    const harness = parseHarnessKind(lane.agent);
    if (scope.kind === 'err' || key.kind === 'err' || harness.kind === 'err') return null;
    const candidate: Candidate = { scope: scope.value, key: key.value, harness: harness.value, ready: READY.has(lane.status) };
    lanesBehind.set(candidate, lane);
    return candidate;
}

export function candidatesOf(board: Board, log: (line: Text) => void): readonly Candidate[] {
    return [...board.lanes.values()].flatMap((lane) => {
        const candidate = candidateOf(lane);
        if (candidate === null) log(must(parseText(`autocompact sweep: skipped lane ${lane.pane}: not a valid session key`)));
        return candidate === null ? [] : [candidate];
    });
}

const emitTo = (events: LaneEvents, event: SafePointEvent): void => {
    if (event.kind === 'session-skipped') events.lane(must(parsePaneId(event.key)), 'autocompact-skipped', textOf(event.gate));
    else if (event.kind === 'safe-point-decided') events.lane(must(parsePaneId(event.key)), 'autocompact-decided', textOf(`${event.verdict}-${event.share}`));
};

const activityOf = (parts: AutocompactParts): Pick<CompactionActivity, 'activeFor' | 'automaticInProgress'> => {
    function activeFor(scope: ScopeId, key: SessionKey): boolean {
        return parts.store.compactions.shownFor(must(parseTabId(scope))).some((record) => record.pane === must(parsePaneId(key)) && ACTIVE.has(record.stage)) || parts.claims.has(must(parsePaneId(key))) === 'held' || parts.store.requests.compactQueued(must(parseTabId(scope)), must(parsePaneId(key))) === 'queued';
    }
    function automaticInProgress(): boolean {
        return parts.store.compactions.autoInProgress() === 'auto-in-progress';
    }
    return { activeFor, automaticInProgress };
};

const signalsOf = (store: Store): Pick<SessionSignals, 'lastBreakAt'> => {
    function lastBreakAt(scope: ScopeId, key: SessionKey): number | null {
        return store.boundaries.lastBreakAt(must(parseTabId(scope)), must(parsePaneId(key)));
    }
    return { lastBreakAt };
};

const readinessOf = (parts: AutocompactParts, store: Store): RecapReadiness => {
    const refresh = refreshVia(parts.recaps, store.records);
    return {
        ensure: async (scope) => {
            const tab = must(parseTabId(scope));
            await parts.recaps.flush(tab, 'autocompact');
            const recap = knownOr(store.records.readRecap(tab), null);
            if (!(recap !== null && hasRecap(recap))) await refresh(tab, lanesOf(parts.informer.current, tab));
        },
    };
};

const inFlightOf = (flight: TranscriptInFlight, candidate: Candidate): Promise<Observed> => {
    const lane = lanesBehind.get(candidate);
    return lane === undefined ? Promise.resolve(unreadable(flightReason(textOf('no lane behind the candidate')))) : flightOf(flight, lane);
};

type AutoAsk = Pick<CompactionAskIn, 'tab' | 'pane' | 'note'>;

export type AutocompactCommands = Pick<DaemonCommands, 'compact'>;

type CompactAsked = Parameters<ConstructorParameters<typeof SafePointWatch>[0]['request']>[0];

interface Binding { commands: AutocompactCommands | null }

const bindings = new WeakMap<SafePointWatch, Binding>();

export function bindAutocompact(watch: SafePointWatch, commands: AutocompactCommands): void {
    const binding = bindings.get(watch);
    if (binding !== undefined) { binding.commands = commands; }
}

async function compactVia(parts: AutocompactParts, commands: AutocompactCommands, ask: AutoAsk): Promise<void> {
    const answer = await commands.compact({ ...ask, origin: 'auto' });
    if (answer.kind === 'ok') { return; }
    parts.log(textOf(`autocompact ${ask.pane}: compaction not started (${answer.kind === 'refused' ? answer.reason : 'unknown'})`));
}

function requestVia(parts: AutocompactParts, binding: Binding): (ask: CompactAsked) => void {
    return (ask): void => {
        const tab = must(parseTabId(ask.scope));
        const pane = must(parsePaneId(ask.key));
        const note = ask.note === null ? null : textOf(ask.note);
        if (binding.commands === null) {
            parts.store.requests.requestCompact({ tab, pane, note, origin: 'auto' });
            return;
        }
        void compactVia(parts, binding.commands, { tab, pane, note });
    };
}

function watchOf(parts: AutocompactParts, binding: Binding): SafePointWatch {
    const store = scopedStore(parts.store);
    const flight = new TranscriptInFlight(parts.transcripts);
    const read = parts.config ?? loadSettings;
    const clock = parts.clock ?? SYSTEM_CLOCK;
    return new SafePointWatch({
        policy: () => read().autocompact, tuning: (): CompactTuning => read().tuning, idleHold: () => read().holdIdle, decider: parts.decider, contexts: parts.contexts, inFlight: (candidate) => inFlightOf(flight, candidate), awaiting: parts.awaiting ?? awaitingPane, emit: (event) => { emitTo(parts.events, event); }, recent: (candidate) => { const lane = lanesBehind.get(candidate); return lane === undefined ? Promise.resolve([]) : parts.recent.of(lane); }, statusOf: (candidate) => parseSessionStatusAtDecision(lanesBehind.get(candidate)?.status), startedAt: instant(clock.now() - process.uptime() * 1000),
        ledger: store.ledger, sessions: signalsOf(store), activity: activityOf(parts), decisions: store.decisions, request: requestVia(parts, binding),
        recaps: readinessOf(parts, store),
        now: () => clock.now(), log: (line) => { parts.log(line); },
    });
}

export function wireAutocompact(parts: AutocompactParts): SafePointWatch {
    const binding: Binding = { commands: null };
    const watch = watchOf(parts, binding);
    bindings.set(watch, binding);
    return watch;
}
