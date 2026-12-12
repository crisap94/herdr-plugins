import { duration, textOf, type Directory, type NonEmptyText, type Text, type Unknown } from '@stateforge-labs/session-ledger';
import type { Store } from '#src/adapters/db/database.ts';
import { fleetFor, serveDesktopWith, sessionThrough, type ApiLink, type DesktopTime } from '#src/adapters/desktop/frontend.ts';
import type { HcCoreFleet } from '#src/adapters/herdr-core/fleet.ts';
import type { SocketPath } from '#src/adapters/herdr-core/sdk-core.ts';
import { HerdrFleetPorts } from '#src/adapters/herdr/fleet.ts';
import { readPaneSession } from '#src/adapters/herdr/snapshot-reading.ts';
import type { Fleet } from '#src/ports/fleet.ts';
import type { FlushTab } from '#src/ports/frontend.ts';
import { type RecapHost, type RecapHostLive, type RecapHostName } from '#src/ports/recap-host.ts';
import type { HostState } from '#src/adapters/os/hosts-file.ts';
import type { Informer } from '#src/recap/application/informer.ts';
import type { CurrentSession } from '#src/recap/application/lane-recent.ts';
import type { SessionId, SessionKey } from '#src/recap/domain/ids.ts';
import type { Presence } from '#src/recap/domain/presence.ts';
import { SYSTEM_TIMERS, type Timers } from '#src/ports/timers.ts';
import { HostRouter } from './host-router.ts';
import { DesktopGate, hostView, ownedStore, ownerForOf, sharedStore } from './owned-store.ts';
import { bootObservations } from './restored-lanes.ts';
import { shutDownWithin } from './shutdown.ts';
import type { Line } from './slots.ts';

export type HostLog = (line: Text | NonEmptyText | Line) => void;

export const storeHostOf = (names: readonly RecapHostName[], gui: Presence): RecapHostName => (gui === 'present' && !names.includes('terminal') ? 'desktop' : 'terminal');

export type InformerFor = (fleet: Fleet, view: Store) => Informer;

interface SocketCell {
    path: SocketPath | undefined;
}

interface Side<F extends Fleet> {
    readonly cell: SocketCell;
    fresh(): F;
    session(fleet: F, pane: SessionKey): Promise<SessionId | null | Unknown>;
    serve(fleet: F): () => Promise<void>;
}

interface Running<F extends Fleet> {
    readonly fleet: F;
    readonly informer: Informer;
    readonly close: () => Promise<void>;
}

class LiveHost<F extends Fleet> implements RecapHost {
    readonly name: RecapHostName;
    readonly view: Store;
    readonly session: CurrentSession;
    private readonly side: Side<F>;
    private readonly informerFor: InformerFor;
    private readonly log: HostLog;
    private current: F;
    private used: Presence = 'absent';
    private running: Running<F> | null = null;
    private halted: Presence = 'absent';
    private loop: Promise<void> = Promise.resolve();

    constructor(name: RecapHostName, view: Store, side: Side<F>, wiring: HostWiring) {
        this.name = name;
        this.view = view;
        this.side = side;
        this.informerFor = wiring.informerFor;
        this.log = wiring.log;
        this.current = side.fresh();
        this.session = (pane): Promise<SessionId | null | Unknown> => this.side.session(this.running?.fleet ?? this.current, pane);
    }

    fleet(): Fleet { return this.running?.fleet ?? this.current; }

    socket(): SocketPath | undefined { return this.side.cell.path; }

    retarget(path: SocketPath): void { this.side.cell.path = path; if (this.running === null) { this.current = this.side.fresh(); } }

    live(): RecapHostLive | null {
        return this.running === null ? null : { fleet: this.running.fleet, informer: this.running.informer };
    }

    stopping(): Promise<void> { return this.loop; }

    async start(): Promise<void> {
        if (this.running !== null) { return; }
        if (this.used === 'present') {
            this.current = this.side.fresh();
        }
        this.used = 'present';
        const fleet = this.current;
        const close = this.side.serve(fleet);
        const informer = this.informerFor(fleet, this.view);
        this.running = { fleet, informer, close };
        bootObservations(this.view.visibility.readHidden(), this.view.views, this.log).forEach((observation) => { informer.push(observation); });
        await informer.enterSubscription();
        this.loop = informer.run();
    }

    async halt(): Promise<void> {
        const running = this.running;
        if (running === null || this.halted === 'present') { return; }
        this.halted = 'present';
        await shutDownWithin(running.fleet, running.informer, this.log);
        await this.loop;
    }

    async release(): Promise<void> {
        const running = this.running;
        if (running === null) { return; }
        this.running = null;
        this.halted = 'absent';
        await running.close();
        await this.loop;
    }

    async stop(): Promise<void> {
        await this.halt();
        await this.release();
    }
}

export interface DesktopEndpoint {
    readonly path?: SocketPath;
    readonly claudeHome?: Directory | null;
    readonly first?: HcCoreFleet;
}

export interface HostWiring {
    readonly root: Directory;
    readonly informerFor: InformerFor;
    readonly log: HostLog;
    readonly flush: FlushTab;
    readonly desktop: DesktopEndpoint;
    readonly terminal?: SocketPath;
    readonly time: DesktopTime;
    readonly api?: ApiLink;
}

interface HostStage {
    readonly opened: Store;
    readonly owned: Store;
    readonly shared: Store;
    readonly gate: DesktopGate;
}

function terminalSide(root: Directory, socket?: SocketPath): Side<HerdrFleetPorts> {
    const cell = { path: socket };
    return {
        cell,
        fresh: (): HerdrFleetPorts => new HerdrFleetPorts(textOf(root), cell.path),
        session: (_fleet, pane): Promise<SessionId | null | Unknown> => readPaneSession(pane, cell.path),
        serve: (): (() => Promise<void>) => (): Promise<void> => Promise.resolve(),
    };
}

function desktopSide(stage: HostStage, wiring: HostWiring): Side<HcCoreFleet> {
    const first: { fleet: HcCoreFleet | null } = { fleet: wiring.desktop.first ?? null };
    const cell = { path: wiring.desktop.path };
    const fresh = (): HcCoreFleet => {
        const given = cell.path === wiring.desktop.path ? first.fleet : null;
        first.fleet = null;
        return given ?? fleetFor(cell.path, wiring.desktop.claudeHome);
    };
    return {
        cell,
        fresh,
        session: (fleet, pane): Promise<SessionId | null | Unknown> => sessionThrough(fleet)(pane),
        serve: (fleet): (() => Promise<void>) => {
            stage.gate.serve(serveDesktopWith({ store: stage.owned, fleet, log: wiring.log, flush: wiring.flush, gate: (tab) => stage.gate.owns(tab), time: wiring.time, ...(wiring.api === undefined ? {} : { api: wiring.api }) }));
            return async (): Promise<void> => {
                stage.gate.close();
                await fleet.shutdown();
            };
        },
    };
}

export function hostFor(name: RecapHostName, stage: HostStage, wiring: HostWiring): RecapHost {
    const view = hostView(stage.shared, stage.opened, name);
    return name === 'terminal' ? new LiveHost(name, view, terminalSide(wiring.root, wiring.terminal), wiring) : new LiveHost(name, view, desktopSide(stage, wiring), wiring);
}

const SETTLE_MS = 100;

function stateOf(host: RecapHost): HostState {
    const live = host.live();
    if (live === null) { return 'off'; }
    return live.informer.listening === 'present' ? 'connected' : 'blind';
}

export class Hosts {
    readonly router: HostRouter;
    private readonly hosts: readonly RecapHost[];
    private readonly timers: Timers;
    private switching: Promise<void> | null = null;
    private closing: Presence = 'absent';

    constructor(router: HostRouter, hosts: readonly RecapHost[], timers: Timers = SYSTEM_TIMERS) {
        this.router = router;
        this.hosts = hosts;
        this.timers = timers;
        router.attach(hosts);
    }

    names(): readonly RecapHostName[] { return this.hosts.map((host) => host.name); }

    socketOf(name: RecapHostName): SocketPath | undefined { const host = this.hosts.find((each) => each.name === name); return host instanceof LiveHost ? host.socket() : undefined; }

    async retarget(name: RecapHostName, path: SocketPath): Promise<void> {
        const host = this.hosts.find((each) => each.name === name);
        if (!(host instanceof LiveHost) || host.socket() === path) { return; }
        host.retarget(path);
        if (host.live() !== null) { await this.stop(name); await this.start(name); }
    }

    async start(name?: RecapHostName): Promise<void> {
        if (this.closing === 'present') { return; }
        const starting = this.hosts.filter((host) => name === undefined || host.name === name).map((host) => host.start());
        this.router.release();
        await Promise.all(starting);
    }

    async stop(name?: RecapHostName): Promise<void> {
        await Promise.all(this.hosts.filter((host) => name === undefined || host.name === name).map((host) => host.stop()));
    }

    async halt(): Promise<void> {
        this.closing = 'present';
        this.hosts.forEach((host) => { host.live()?.informer.stop(); });
        await this.switching;
        await Promise.all(this.hosts.map((host) => host.halt()));
    }

    async release(): Promise<void> {
        this.kill();
        await this.switching;
        await Promise.all(this.hosts.map((host) => host.release()));
    }

    kill(): void {
        this.closing = 'present';
        this.hosts.forEach((host) => { host.live()?.informer.drop(); });
    }

    states(): ReadonlyMap<RecapHostName, HostState> {
        return new Map(this.hosts.map((host) => [host.name, stateOf(host)]));
    }

    follow(wanted: readonly RecapHostName[]): void {
        if (this.switching !== null || this.closing === 'present') { return; }
        const live = this.hosts.filter((host) => host.live() !== null).map((host) => host.name);
        const stopping = live.filter((name) => !wanted.includes(name));
        const starting = this.names().filter((name) => wanted.includes(name) && !live.includes(name));
        if (stopping.length === 0 && starting.length === 0) { return; }
        this.switching = (async (): Promise<void> => {
            for (const name of stopping) { await this.stop(name); }
            for (const name of starting) { await this.start(name); }
        })().finally(() => { this.switching = null; });
    }

    async stopped(): Promise<void> {
        for (;;) {
            await Promise.all(this.hosts.map((host) => host.stopping()));
            if (this.switching === null && this.hosts.every((host) => host.live() === null)) { return; }
            await (this.switching ?? this.timers.sleep(duration(SETTLE_MS)));
        }
    }
}

export interface HostSetup {
    readonly names: readonly RecapHostName[];
    readonly storeHost: RecapHostName;
    readonly timers?: Timers;
}

export interface Staged {
    readonly router: HostRouter;
    readonly owned: Store;
    readonly shared: Store;
    hosts(wiring: HostWiring): Hosts;
}

export function stageHosts(opened: Store, setup: HostSetup): Staged {
    opened.tabHosts.claimUnowned(setup.storeHost);
    const router = new HostRouter();
    const owned = ownedStore(opened, ownerForOf(opened.tabHosts, router, setup.storeHost));
    const gate = new DesktopGate(opened.tabHosts);
    const shared = sharedStore({ owned, opened, gate, terminal: setup.names.includes('terminal') ? 'present' : 'absent' });
    const stage: HostStage = { opened, owned, shared, gate };
    return {
        router, owned, shared,
        hosts: (wiring): Hosts => new Hosts(router, setup.names.map((name) => hostFor(name, stage, wiring)), setup.timers),
    };
}
