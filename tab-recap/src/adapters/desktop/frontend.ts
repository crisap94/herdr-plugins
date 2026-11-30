import { join } from 'node:path';
import type { ScopeId } from '#src/recap/domain/ids.ts';
import { parseDirectory, type Directory } from '@stateforge-labs/session-ledger';
import { instant, type Instant } from '@stateforge-labs/session-ledger';
import { must } from '@stateforge-labs/session-ledger';
import { guiDirectory } from '#src/daemon/config.ts';
import type { CurrentSession } from '#src/recap/application/lane-recent.ts';
import type { NonEmptyText } from '@stateforge-labs/session-ledger';
import type { Store } from '../db/database.ts';
import type { Frontend, FlushTab } from '#src/ports/frontend.ts';
import { AllHidden } from './all-hidden.ts';
import { DesktopReads } from './expanded.ts';
import type { GuiReads } from '#src/recap/application/gui-tab-reads.ts';
import { GuiPublisher, type GuiPublisherDeps } from './publisher.ts';
import type { Presence } from '#src/recap/domain/presence.ts';
import { DesktopBus } from './bus.ts';
import type { Lease } from '#src/recap/application/typing-scope.ts';
import { DesktopEngine, type EngineParts } from './engine.ts';
import { desktopPrinter } from './handoff.ts';
import { OpenLeases } from './lease.ts';
import { startDesktopApi } from './api/start.ts';
import { HcCoreFleet } from '../herdr-core/fleet.ts';
import type { SocketPath } from '../herdr-core/sdk-core.ts';
import { claudeSessions, defaultClaudeHome } from '../herdr-core/sessions.ts';
import { AUTO_PATH_KINDS, PathHarnessDirectory } from '../harness/on-path.ts';
import { PublishingRecords } from './publishing-records.ts';
import { PaneTypingLease, type Acquired } from '#src/recap/application/typing-lease.ts';
import { parseMilliseconds, parseNonEmptyText } from '@stateforge-labs/session-ledger';
import { setTimeout as sleep } from 'node:timers/promises';
import { PublishingViews } from './publishing-views.ts';

export function fleetFor(path?: SocketPath, claudeHome: Directory | null = defaultClaudeHome()): HcCoreFleet {
    const parts = { harnesses: new PathHarnessDirectory(AUTO_PATH_KINDS), sessions: claudeSessions(claudeHome), ...(path === undefined ? {} : { path }) };
    return new HcCoreFleet(parts);
}

export function sessionThrough(fleet: HcCoreFleet): CurrentSession {
    return (pane) => fleet.sessionOf(pane);
}

const now = (): Instant => instant(Date.now());

const guiTree = (): Directory => must(parseDirectory(join(guiDirectory(), 'gui')));

interface Shared {
    readonly bus: DesktopBus;
    readonly leases: OpenLeases;
}

interface Publishing {
    readonly publish: (tab: ScopeId) => void;
    readonly forget: (tab: ScopeId) => void;
}

function publisherFor(store: Store, log: (line: NonEmptyText) => void, shared: Shared, gate: PublishGate): Publishing {
    const dir = guiTree();
    const later: { publisher: GuiPublisher | null } = { publisher: null };
    const publish = (tab: ScopeId): void => { if (gate(tab) === 'present') { later.publisher?.publish(tab); } };
    const reads = new DesktopReads({ store, dir, now, republish: publish, mode: 'daemon', leases: shared.leases });
    const deps: GuiPublisherDeps = { dir, records: store.records, views: store.views, now, log, bus: shared.bus, reads: (tab, view): GuiReads => reads.read(tab, view) };
    later.publisher = new GuiPublisher(deps);
    return { publish, forget: (tab): void => { reads.forget(tab); } };
}

const DESKTOP_REPLY_OWNER = must(parseNonEmptyText('tab-recap-reply'));
const NO_WAIT = must(parseMilliseconds(0));

function typingOf(fleet: HcCoreFleet, log: (line: NonEmptyText) => void): EngineParts['typing'] {
    const lease = new PaneTypingLease({ owner: DESKTOP_REPLY_OWNER, tokens: fleet, panes: fleet, now, pause: (span): Promise<void> => sleep(Number(span)), log: (line): void => { const kept = parseNonEmptyText(line); if (kept.kind === 'ok') { log(kept.value); } } });
    return (pane): Lease => ({ acquire: (): Promise<Acquired> => lease.acquire(pane, NO_WAIT), release: (): Promise<void> => lease.release(pane) });
}

function engineFor(store: Store, fleet: HcCoreFleet, publishing: Publishing, flush: FlushTab, log: (line: NonEmptyText) => void): DesktopEngine {
    const republish = (tab: ScopeId): void => {
        publishing.forget(tab);
        publishing.publish(tab);
    };
    return new DesktopEngine({ ledger: store.ledger, stories: store.stories, records: store.records, views: store.views, printer: desktopPrinter(fleet, flush), now, republish, requests: store.requests, agents: fleet.agents(), typing: typingOf(fleet, log) });
}

export type PublishGate = (tab: ScopeId) => Presence;

export interface DesktopServing {
    publish(tab: ScopeId): void;
    close(): void;
}

const everyTab: PublishGate = () => 'present';

export function serveDesktop(store: Store, fleet: HcCoreFleet, log: (line: NonEmptyText) => void, flush: FlushTab, gate: PublishGate = everyTab): DesktopServing {
    const shared: Shared = { bus: new DesktopBus(now), leases: new OpenLeases(now) };
    const publishing = publisherFor(store, log, shared, gate);
    const api = startDesktopApi({ dir: guiTree(), ...shared, requests: store.requests, now, engine: engineFor(store, fleet, publishing, flush, log) }, log);
    return { publish: publishing.publish, close: (): void => { api?.close(); } };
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
