import type { Count, Milliseconds, Probability, Text, Unknown } from '@stateforge-labs/session-ledger';
import { SystemClock } from '#src/adapters/os/system-clock.ts';
import type { AgentPanes } from '#src/ports/agents.ts';
import type { ClosedEvery, ColumnLayoutResult, Done, OpenResult, ResizeDirection } from '#src/ports/columns.ts';
import type { Fleet } from '#src/ports/fleet.ts';
import type { FleetFeed, FleetSnapshotResult, FleetStreamResult } from '#src/ports/fleet-source.ts';
import type { HarnessList } from '#src/ports/harnesses.ts';
import type { LaneTokenMap } from '#src/ports/lane-tokens.ts';
import type { Notice, NotifierPort } from '#src/ports/notifier.ts';
import type { PaneTokensResult } from '#src/ports/pane-tokens.ts';
import { hostOfIdShape, type HostedId, type RecapHost, type RecapHostName } from '#src/ports/recap-host.ts';
import type { ScreenOutcome } from '#src/ports/screens.ts';
import type { WorkspaceList, WorkspaceTokenMap } from '#src/ports/workspace-tokens.ts';
import { Informer } from '#src/recap/application/informer.ts';
import type { CurrentSession } from '#src/recap/application/lane-recent.ts';
import { seededOf, type Board, type Shape } from '#src/recap/domain/board.ts';
import { holdsPane, holdsTab, idsOf, unionOf } from './board-union.ts';
import type { Observation } from '#src/recap/domain/fold.ts';
import { parsePaneId, parseTabId, type ScopeId, type SessionId, type SessionKey, type WorkspaceId } from '#src/recap/domain/ids.ts';
import { DEFAULT_POLICY } from '#src/recap/domain/policy.ts';
import type { Presence } from '#src/recap/domain/presence.ts';
import { NO_HOST, NO_RUNNING_HOST, NOT_A_FEED, RoutedFleet, unreachable, type Hosted, type Routes } from './routed-fleet.ts';

export { holdsPane, holdsTab, unionOf };

interface Waiting {
    readonly host: RecapHostName | null;
    readonly observation: Observation;
}

export class HostRouter implements NotifierPort, Routes {
    readonly fleet: Fleet;
    readonly board: Informer;
    readonly session: CurrentSession;
    private hosts: readonly RecapHost[] = [];
    private waiting: readonly Waiting[] = [];
    private readonly reporters = new Map<SessionKey, Fleet>();

    constructor() {
        this.fleet = new RoutedFleet(this);
        this.board = new RoutedBoard(this);
        this.session = (pane): Promise<SessionId | null | Unknown> => {
            const found = this.hostOfPane(pane)?.host ?? this.soleHost();
            return found === null ? Promise.resolve(unreachable(NO_HOST)) : found.session(pane);
        };
    }

    attach(hosts: readonly RecapHost[]): void {
        this.hosts = hosts;
    }

    running(): readonly Hosted[] {
        return this.hosts.flatMap((host) => {
            const live = host.live();
            return live === null ? [] : [{ host, live }];
        });
    }

    named(name: RecapHostName): Hosted | null {
        return this.running().find((each) => each.host.name === name) ?? null;
    }

    informerOf(name: RecapHostName): Informer | null {
        return this.named(name)?.live.informer ?? null;
    }

    get current(): Board {
        const running = this.running();
        const union = unionOf(running.map((each) => each.live.informer.current));
        const listening = running.filter((each) => each.live.informer.listening === 'present');
        return listening.length === 0 ? union : { ...union, seeded: seededOf(listening.every((each) => each.live.informer.current.seeded)) };
    }

    get listening(): Presence {
        return this.running().some((each) => each.live.informer.listening === 'present') ? 'present' : 'absent';
    }

    hostOfPane(pane: SessionKey): Hosted | null {
        const running = this.running();
        const held = running.find((each) => holdsPane(each.live.informer.current, pane) === 'present') ?? running.find((each) => each.live.fleet === this.reporters.get(pane));
        return held ?? this.shaped(this.followedByShape(pane));
    }

    private shaped(name: RecapHostName | null): Hosted | null {
        return name === null ? null : this.named(name);
    }

    sawPane(pane: SessionKey, fleet: Fleet): void {
        this.reporters.set(pane, fleet);
    }

    soleFleet(): Fleet | null {
        const listening = this.running().filter((each) => each.live.informer.listening === 'present');
        if (listening.length === 0) {
            return this.soleHost()?.fleet() ?? this.standby();
        }
        return this.soleHost()?.fleet() ?? (listening.length === 1 ? listening[0]?.live.fleet ?? null : null);
    }

    private soleHost(): RecapHost | null {
        const [only] = this.hosts;
        return this.hosts.length === 1 && only !== undefined ? only : null;
    }

    hostOfTab(tab: ScopeId): RecapHostName | null {
        return this.hostedTab(tab)?.host.name ?? null;
    }

    hostedTab(tab: ScopeId): Hosted | null {
        return this.running().find((each) => holdsTab(each.live.informer.current, tab) === 'present') ?? null;
    }

    fallback(): Hosted | null {
        return this.named('terminal') ?? this.running()[0] ?? null;
    }

    standby(): Fleet | null {
        const terminal = this.hosts.find((host) => host.name === 'terminal');
        if (terminal !== undefined) {
            return this.named('terminal')?.live.fleet ?? terminal.fleet();
        }
        return this.fallback()?.live.fleet ?? this.hosts[0]?.fleet() ?? null;
    }

    harnessHost(): Fleet | null {
        return this.hosts.find((host) => host.name === 'terminal')?.fleet() ?? null;
    }

    push(observation: Observation): void {
        const routed = this.routeOf(observation);
        const owner = routed === null ? this.ownerByShape(observation) : null;
        if (owner === null) {
            this.deliver(routed ?? this.fallback(), null, observation);
        } else {
            this.pushTo(owner, observation);
        }
    }

    private ownerByShape(observation: Observation): RecapHostName | null {
        return idsOf(observation).map((id) => this.followedByShape(id)).find((name) => name !== null) ?? null;
    }

    followedByShape(id: HostedId): RecapHostName | null {
        const owner = hostOfIdShape(id);
        return this.hosts.some((host) => host.name === owner) ? owner : null;
    }

    pushTo(name: RecapHostName, observation: Observation): void {
        this.deliver(this.named(name), name, observation);
    }

    private deliver(target: Hosted | null, name: RecapHostName | null, observation: Observation): void {
        if (target !== null) {
            target.live.informer.push(observation);
        } else if (this.hosts.some((host) => name === null || host.name === name)) {
            this.waiting = [...this.waiting, { host: name, observation }];
        }
    }

    release(): void {
        const held = this.waiting;
        this.waiting = [];
        held.forEach((each) => { if (each.host === null) { this.push(each.observation); } else { this.pushTo(each.host, each.observation); } });
    }

    private routeOf(observation: Observation): Hosted | null {
        if (observation.kind === 'detected') {
            return this.detectedBy(observation.lane.paneId, observation.lane.tabId);
        }
        if (observation.kind === 'visibility') {
            return observation.target === 'all' ? null : this.hostedTab(observation.target.tab);
        }
        const byTab = 'tab' in observation ? this.hostedTab(observation.tab) : null;
        return byTab ?? ('pane' in observation ? this.hostOfPane(observation.pane) : null);
    }

    private detectedBy(paneId: Text, tabId: Text): Hosted | null {
        const pane = parsePaneId(paneId);
        const tab = parseTabId(tabId);
        return (pane.kind === 'ok' ? this.hostOfPane(pane.value) : null) ?? (tab.kind === 'ok' ? this.hostedTab(tab.value) : null);
    }

    notify(title: Text, body: Text): Promise<Notice> {
        const target = this.standby();
        return target === null ? Promise.resolve(unreachable(NO_RUNNING_HOST)) : target.notify(title, body);
    }
}

const NO_FEED: FleetFeed = {
    snapshot: (): Promise<FleetSnapshotResult> => Promise.resolve(unreachable(NOT_A_FEED)),
    subscribe: (): Promise<FleetStreamResult> => Promise.resolve(unreachable(NOT_A_FEED)),
};

class RoutedBoard extends Informer {
    private readonly router: HostRouter;

    constructor(router: HostRouter) {
        super(NO_FEED, new SystemClock(), DEFAULT_POLICY, { onIntents: (): Promise<void> => Promise.resolve(), onBlind: (): void => { }, onUnknownKind: (): void => { }, onBeat: (): void => { }, sessionIdentity: (): null => null });
        this.router = router;
    }

    override get current(): Board {
        return this.router.current;
    }

    override get listening(): Presence {
        return this.router.listening;
    }

    override push(observation: Observation): void {
        this.router.push(observation);
    }

    override enterSubscription(): Promise<void> {
        return Promise.resolve();
    }

    override reconcile(): Promise<void> {
        return Promise.resolve();
    }

    override tick(): void { }

    override resync(): void { }

    override run(): Promise<void> {
        return Promise.resolve();
    }

    override stop(): void { }
}

export class LateNotifier implements Fleet {
    private readonly first: Fleet;
    private next: NotifierPort | null = null;

    constructor(first: Fleet) {
        this.first = first;
    }

    bind(next: NotifierPort): void {
        this.next = next;
    }

    notify(title: Text, body: Text): Promise<Notice> {
        return (this.next ?? this.first).notify(title, body);
    }

    snapshot(): Promise<FleetSnapshotResult> {
        return this.first.snapshot();
    }

    subscribe(...topics: Parameters<Fleet['subscribe']>): Promise<FleetStreamResult> {
        return this.first.subscribe(...topics);
    }

    layout(tab: ScopeId): Promise<ColumnLayoutResult> {
        return this.first.layout(tab);
    }

    open(tab: ScopeId, target: Text, shape: Shape): Promise<OpenResult> {
        return this.first.open(tab, target, shape);
    }

    resize(pane: SessionKey, direction: ResizeDirection, amount: Probability): Promise<Done> {
        return this.first.resize(pane, direction, amount);
    }

    close(pane: SessionKey): Promise<Done> {
        return this.first.close(pane);
    }

    closeEvery(): Promise<ClosedEvery> {
        return this.first.closeEvery();
    }

    available(): Promise<HarnessList> {
        return this.first.available();
    }

    readScreen(pane: SessionKey, lines: Count): Promise<ScreenOutcome> {
        return this.first.readScreen(pane, lines);
    }

    report(pane: SessionKey, tokens: LaneTokenMap, ttlMs: Milliseconds): Promise<Done> {
        return this.first.report(pane, tokens, ttlMs);
    }

    read(pane: SessionKey): Promise<PaneTokensResult> {
        return this.first.read(pane);
    }

    reportWorkspace(workspace: WorkspaceId, tokens: WorkspaceTokenMap, ttlMs: Milliseconds): Promise<Done> {
        return this.first.reportWorkspace(workspace, tokens, ttlMs);
    }

    workspaces(): Promise<WorkspaceList> {
        return this.first.workspaces();
    }

    agents(): AgentPanes {
        return this.first.agents();
    }
}
