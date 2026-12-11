import { join } from 'node:path';
import type { ScopeId } from '#src/recap/domain/ids.ts';
import { parseDirectory, type Directory } from '@stateforge-labs/session-ledger';
import type { Clock, Instant } from '@stateforge-labs/session-ledger';
import { must } from '@stateforge-labs/session-ledger';
import { guiDirectory, loadSettings, messagesOf, remoteGuiDirectory } from '#src/daemon/config.ts';
import type { SeenLane } from '#src/recap/domain/lane.ts';
import { RemoteRecaps } from '#src/recap/application/remote-recaps.ts';
import { desktopSettings } from '#src/daemon/desktop-settings.ts';
import type { CurrentSession } from '#src/recap/application/lane-recent.ts';
import type { NonEmptyText } from '@stateforge-labs/session-ledger';
import type { Store } from '../db/database.ts';
import { scopedStore } from '../db/scoped-reads.ts';
import type { Frontend, FlushTab } from '#src/ports/frontend.ts';
import { AllHidden } from './all-hidden.ts';
import { DesktopReads } from './expanded.ts';
import type { GuiReads } from '#src/recap/application/gui-tab-reads.ts';
import { GuiPublisher, type GuiPublisherDeps } from './publisher.ts';
import type { Presence } from '#src/recap/domain/presence.ts';
import { DaemonBus } from '../api/bus.ts';
import type { Lease } from '#src/recap/application/typing-scope.ts';
import { DesktopEngine, type EngineParts } from './engine.ts';
import { desktopPrinter } from './handoff.ts';
import { OpenLeases } from './lease.ts';
import { startDesktopApi } from '../api/start.ts';
import { HcCoreFleet } from '../herdr-core/fleet.ts';
import type { SocketPath } from '../herdr-core/sdk-core.ts';
import { claudeSessions, defaultClaudeHome } from '../herdr-core/sessions.ts';
import { AUTO_PATH_KINDS, PathHarnessDirectory } from '../harness/on-path.ts';
import { PublishingRecords } from './publishing-records.ts';
import { PaneTypingLease, type Acquired } from '#src/recap/application/typing-lease.ts';
import { parseMilliseconds, parseNonEmptyText } from '@stateforge-labs/session-ledger';
import { DETACHED_TIMERS, SYSTEM_CLOCK, SYSTEM_TIMERS, type Timers } from '#src/ports/timers.ts';
import { BUS_RING } from '../api/constants.ts';
import { PublishingViews } from './publishing-views.ts';

export function fleetFor(path?: SocketPath, claudeHome: Directory | null = defaultClaudeHome()): HcCoreFleet {
    const parts = { harnesses: new PathHarnessDirectory(AUTO_PATH_KINDS), sessions: claudeSessions(claudeHome), ...(path === undefined ? {} : { path }) };
    return new HcCoreFleet(parts);
}

export function sessionThrough(fleet: HcCoreFleet): CurrentSession {
    return (pane) => fleet.sessionOf(pane);
}

const guiTree = (): Directory => must(parseDirectory(join(guiDirectory(), 'gui')));

interface Shared {
    readonly bus: DaemonBus;
    readonly leases: OpenLeases;
}

interface Publishing {
    readonly publish: (tab: ScopeId) => void;
    readonly forget: (tab: ScopeId) => void;
    readonly stop: () => void;
}

export interface DesktopTime {
    readonly clock: Clock;
    readonly timers?: Timers;
}

export type PublishGate = (tab: ScopeId) => Presence;

export interface DesktopServeParts {
    readonly store: Store;
    readonly fleet: HcCoreFleet;
    readonly log: (line: NonEmptyText) => void;
    readonly flush: FlushTab;
    readonly gate: PublishGate;
    readonly time: DesktopTime;
}

const unlaned = (store: Store, tab: ScopeId): Presence => ((store.views.readTab(tab)?.lanes.length ?? 0) === 0 ? 'present' : 'absent');

function remoteFor(parts: DesktopServeParts, publish: (tab: ScopeId) => void): RemoteRecaps {
    const { store, fleet, log, gate, time } = parts;
    const shown = (tab: ScopeId): Presence => (gate(tab) === 'present' || unlaned(store, tab) === 'present' ? 'present' : 'absent');
    const remote = new RemoteRecaps({ gui: fleet.remoteGui(), lanes: (): readonly SeenLane[] => fleet.remoteLanes(), path: remoteGuiDirectory(), now: (): Instant => time.clock.now(), timers: time.timers ?? DETACHED_TIMERS, log, changed: publish, shown });
    fleet.onRemoteChange((tab): void => { remote.touch(tab); if (shown(tab) === 'present') { publish(tab); } });
    remote.start();
    return remote;
}

function publisherFor(parts: DesktopServeParts, shared: Shared): Publishing {
    const { store, log, gate, time } = parts;
    const now = (): Instant => time.clock.now();
    const dir = guiTree();
    const later: { publisher: GuiPublisher | null; remote: RemoteRecaps | null } = { publisher: null, remote: null };
    const publish = (tab: ScopeId): void => { if (gate(tab) === 'present' || later.remote?.hasLanes(tab) === 'present' && unlaned(store, tab) === 'present') { later.publisher?.publish(tab); } };
    const reads = new DesktopReads({ store, dir, now, republish: publish, mode: 'daemon', leases: shared.leases, timers: time.timers ?? DETACHED_TIMERS });
    later.remote = remoteFor(parts, publish);
    const deps: GuiPublisherDeps = { dir, records: store.records, views: store.views, now, log, bus: shared.bus, reads: (tab, view): GuiReads => reads.read(tab, view),
        shared: store.sessionHistory, messages: messagesOf(), share: () => loadSettings().sessionShare, remote: later.remote };
    later.publisher = new GuiPublisher(deps);
    return { publish, forget: (tab): void => { reads.forget(tab); }, stop: (): void => { later.remote?.close(); } };
}

const DESKTOP_REPLY_OWNER = must(parseNonEmptyText('tab-recap-reply'));
const NO_WAIT = must(parseMilliseconds(0));

function typingOf(fleet: HcCoreFleet, log: (line: NonEmptyText) => void, now: () => Instant, timers: Timers): EngineParts['typing'] {
    const lease = new PaneTypingLease({ owner: DESKTOP_REPLY_OWNER, tokens: fleet, panes: fleet, now, pause: (span): Promise<void> => timers.sleep(span), log: (line): void => { const kept = parseNonEmptyText(line); if (kept.kind === 'ok') { log(kept.value); } } });
    return (pane): Lease => ({ acquire: (): Promise<Acquired> => lease.acquire(pane, NO_WAIT), release: (): Promise<void> => lease.release(pane) });
}

function engineFor(parts: DesktopServeParts, publishing: Publishing): DesktopEngine {
    const { store, fleet, flush, log, time } = parts;
    const now = (): Instant => time.clock.now();
    const republish = (tab: ScopeId): void => {
        publishing.forget(tab);
        publishing.publish(tab);
    };
    return new DesktopEngine({ ledger: store.ledger, stories: store.stories, records: store.records, views: store.views, printer: desktopPrinter(fleet, flush), now, republish, requests: store.requests, agents: fleet.agents(), typing: typingOf(fleet, log, now, time.timers ?? SYSTEM_TIMERS) });
}

export interface DesktopServing {
    publish(tab: ScopeId): void;
    close(): void;
}

const everyTab: PublishGate = () => 'present';

export function serveDesktopWith(given: DesktopServeParts): DesktopServing {
    const parts: DesktopServeParts = { ...given, store: scopedStore(given.store) };
    const now = (): Instant => parts.time.clock.now();
    const shared: Shared = { bus: new DaemonBus(now, BUS_RING, parts.time.timers ?? DETACHED_TIMERS), leases: new OpenLeases(now) };
    const publishing = publisherFor(parts, shared);
    const api = startDesktopApi({ dir: guiTree(), ...shared, requests: parts.store.requests, now, engine: engineFor(parts, publishing), settings: desktopSettings }, parts.log);
    return { publish: publishing.publish, close: (): void => { publishing.stop(); api?.close(); } };
}

export function serveDesktop(store: Store, fleet: HcCoreFleet, log: (line: NonEmptyText) => void, flush: FlushTab, gate: PublishGate = everyTab): DesktopServing {
    return serveDesktopWith({ store, fleet, log, flush, gate, time: { clock: SYSTEM_CLOCK } });
}

export function desktopFrontend(path?: SocketPath, claudeHome?: Directory | null): Frontend {
    const fleet = fleetFor(path, claudeHome);
    return {
        fleet,
        session: sessionThrough(fleet),
        wrap: (store, log, flush): Store => {
            const serving = serveDesktop(store, fleet, log, flush);
            const publish = (tab: ScopeId): void => { serving.publish(tab); };
            return { ...store, records: new PublishingRecords(store.records, publish), views: new PublishingViews(store.views, publish), visibility: new AllHidden(), close: (): void => { serving.close(); store.close(); } };
        },
        bindRouter: (): void => { },
    };
}
