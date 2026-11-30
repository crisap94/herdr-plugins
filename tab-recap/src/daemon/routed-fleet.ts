import { causeOf, must, parseCount, parseText, unknown, type Count, type Milliseconds, type Probability, type Text, type Unknown } from '@stateforge-labs/session-ledger';
import { AUTO_PATH_KINDS, PathHarnessDirectory } from '#src/adapters/harness/on-path.ts';
import type { AgentLookup, AgentPanes, LineBehavior, PromptStance, Prompted, PromptWaitFor } from '#src/ports/agents.ts';
import type { ClosedEvery, ColumnLayoutResult, Done, OpenResult, ResizeDirection } from '#src/ports/columns.ts';
import type { Fleet } from '#src/ports/fleet.ts';
import type { FleetSnapshot, FleetSnapshotResult, FleetStreamResult } from '#src/ports/fleet-source.ts';
import type { HarnessList } from '#src/ports/harnesses.ts';
import type { LaneTokenMap } from '#src/ports/lane-tokens.ts';
import type { Notice } from '#src/ports/notifier.ts';
import type { PaneTokensResult } from '#src/ports/pane-tokens.ts';
import type { RecapHost, RecapHostLive } from '#src/ports/recap-host.ts';
import type { ScreenOutcome } from '#src/ports/screens.ts';
import type { WorkspaceList, WorkspaceTokenMap } from '#src/ports/workspace-tokens.ts';
import type { Shape } from '#src/recap/domain/board.ts';
import type { CompactionLine } from '#src/recap/domain/compaction-plan.ts';
import type { ScopeId, SessionKey, WorkspaceId } from '#src/recap/domain/ids.ts';

export const NO_HOST = must(parseText('no recap host shows this pane'));
const NO_TAB_HOST = must(parseText('no recap host shows this tab'));
export const NO_RUNNING_HOST = must(parseText('no recap host is running'));
export const NOT_A_FEED = must(parseText('the recap host router is not a feed'));

export const unreachable = (detail: Text): Unknown => unknown({ why: 'unreachable', detail: causeOf(detail) });

export interface Hosted {
    readonly host: RecapHost;
    readonly live: RecapHostLive;
}

export interface Routes {
    running(): readonly Hosted[];
    hostOfPane(pane: SessionKey): Hosted | null;
    hostedTab(tab: ScopeId): Hosted | null;
    fallback(): Hosted | null;
    harnessHost(): Fleet | null;
    soleFleet(): Fleet | null;
    notify(title: Text, body: Text): Promise<Notice>;
}

const mergedMap = <K, V>(maps: readonly ReadonlyMap<K, V>[]): ReadonlyMap<K, V> => new Map(maps.flatMap((map) => [...map]));

function unionOfSnapshots(snapshots: readonly FleetSnapshot[]): FleetSnapshot {
    const seen = snapshots.map((snap) => snap.seen);
    return {
        kind: 'snapshot',
        seen: {
            focusedTab: seen.find((each) => each.focusedTab !== undefined && each.focusedTab !== null)?.focusedTab ?? null,
            lanes: seen.flatMap((each) => each.lanes),
            panes: seen.flatMap((each) => each.panes),
            columns: seen.flatMap((each) => each.columns),
            widths: mergedMap(seen.map((each) => each.widths)),
        },
        focusedTab: snapshots.find((snap) => snap.focusedTab !== null)?.focusedTab ?? null,
        paneTokens: mergedMap(snapshots.map((snap) => snap.paneTokens)),
    };
}

class RoutedAgents implements AgentPanes {
    private readonly router: Routes;

    constructor(router: Routes) {
        this.router = router;
    }

    private agentsOf(pane: SessionKey): AgentPanes | null {
        return (this.router.hostOfPane(pane)?.live.fleet ?? this.router.soleFleet())?.agents() ?? null;
    }

    status(pane: SessionKey): Promise<AgentLookup> {
        return this.agentsOf(pane)?.status(pane) ?? Promise.resolve(unreachable(NO_HOST));
    }

    prompt(pane: SessionKey, text: Text, wait: PromptWaitFor | undefined, behavior: PromptStance): Promise<Prompted> {
        return this.agentsOf(pane)?.prompt(pane, text, wait, behavior) ?? Promise.resolve(unreachable(NO_HOST));
    }

    typeLine(pane: SessionKey, line: CompactionLine, behavior: LineBehavior): Promise<Prompted> {
        return this.agentsOf(pane)?.typeLine(pane, line, behavior) ?? Promise.resolve(unreachable(NO_HOST));
    }

    askNote(tab: ScopeId, pane: SessionKey | null): Promise<Done> {
        const found = (this.router.hostedTab(tab) ?? (pane === null ? null : this.router.hostOfPane(pane)))?.live.fleet ?? this.router.soleFleet();
        return found === null ? Promise.resolve(unreachable(NO_TAB_HOST)) : found.agents().askNote(tab, pane);
    }
}

export class RoutedFleet implements Fleet {
    private readonly router: Routes;
    private readonly routedAgents: RoutedAgents;
    private readonly path = new PathHarnessDirectory(AUTO_PATH_KINDS);

    constructor(router: Routes) {
        this.router = router;
        this.routedAgents = new RoutedAgents(router);
    }

    private paneFleet(pane: SessionKey): Fleet | null {
        return this.router.hostOfPane(pane)?.live.fleet ?? this.router.soleFleet();
    }

    private fleets(): readonly Fleet[] {
        const running = this.router.running().map((each) => each.live.fleet);
        const sole = this.router.soleFleet();
        return running.length > 0 || sole === null ? running : [sole];
    }

    private tabFleet(tab: ScopeId): Fleet | null {
        return this.router.hostedTab(tab)?.live.fleet ?? this.router.soleFleet();
    }

    async snapshot(): Promise<FleetSnapshotResult> {
        const running = this.router.running();
        const [only] = running;
        if (only === undefined) {
            return this.router.soleFleet()?.snapshot() ?? unreachable(NO_RUNNING_HOST);
        }
        if (running.length === 1) {
            return only.live.fleet.snapshot();
        }
        const taken = await Promise.all(running.map((each) => each.live.fleet.snapshot()));
        const seen = taken.flatMap((snap) => (snap.kind === 'snapshot' ? [snap] : []));
        return seen.length === 0 ? (taken[0] ?? unreachable(NO_RUNNING_HOST)) : unionOfSnapshots(seen);
    }

    subscribe(): Promise<FleetStreamResult> {
        return Promise.resolve(unreachable(NOT_A_FEED));
    }

    layout(tab: ScopeId): Promise<ColumnLayoutResult> {
        return this.tabFleet(tab)?.layout(tab) ?? Promise.resolve(unreachable(NO_TAB_HOST));
    }

    open(tab: ScopeId, target: Text, shape: Shape): Promise<OpenResult> {
        return this.tabFleet(tab)?.open(tab, target, shape) ?? Promise.resolve(unreachable(NO_TAB_HOST));
    }

    resize(pane: SessionKey, direction: ResizeDirection, amount: Probability): Promise<Done> {
        return this.paneFleet(pane)?.resize(pane, direction, amount) ?? Promise.resolve(unreachable(NO_HOST));
    }

    close(pane: SessionKey): Promise<Done> {
        return this.paneFleet(pane)?.close(pane) ?? Promise.resolve(unreachable(NO_HOST));
    }

    async closeEvery(): Promise<ClosedEvery> {
        const closed = await Promise.all(this.fleets().map((each) => each.closeEvery()));
        const tallies = closed.flatMap((each) => (each.kind === 'closed' ? [each] : []));
        if (tallies.length === 0) {
            return closed[0] ?? unreachable(NO_RUNNING_HOST);
        }
        const sum = (pick: (tally: (typeof tallies)[number]) => Count): Count => tallies.map(pick).reduce<Count>((total, each) => must(parseCount(total + each)), must(parseCount(0)));
        return { kind: 'closed', closed: sum((tally) => tally.closed), failed: sum((tally) => tally.failed) };
    }

    available(): Promise<HarnessList> {
        return (this.router.harnessHost() ?? this.path).available();
    }

    readScreen(pane: SessionKey, lines: Count): Promise<ScreenOutcome> {
        return this.paneFleet(pane)?.readScreen(pane, lines) ?? Promise.resolve(unreachable(NO_HOST));
    }

    report(pane: SessionKey, tokens: LaneTokenMap, ttlMs: Milliseconds): Promise<Done> {
        return this.paneFleet(pane)?.report(pane, tokens, ttlMs) ?? Promise.resolve(unreachable(NO_HOST));
    }

    read(pane: SessionKey): Promise<PaneTokensResult> {
        return this.paneFleet(pane)?.read(pane) ?? Promise.resolve(unreachable(NO_HOST));
    }

    reportWorkspace(workspace: WorkspaceId, tokens: WorkspaceTokenMap, ttlMs: Milliseconds): Promise<Done> {
        return (this.router.fallback()?.live.fleet ?? this.router.soleFleet())?.reportWorkspace(workspace, tokens, ttlMs) ?? Promise.resolve(unreachable(NO_RUNNING_HOST));
    }

    async workspaces(): Promise<WorkspaceList> {
        const listed = await Promise.all(this.fleets().map((each) => each.workspaces()));
        const found = listed.flatMap((each) => (each.kind === 'workspaces' ? [each.ids] : []));
        return found.length === 0 ? (listed[0] ?? unreachable(NO_RUNNING_HOST)) : { kind: 'workspaces', ids: [...new Set(found.flat())] };
    }

    notify(title: Text, body: Text): Promise<Notice> {
        return this.router.notify(title, body);
    }

    agents(): AgentPanes {
        return this.routedAgents;
    }
}
