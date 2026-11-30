import { lanesOf } from '#src/recap/domain/board.ts';
import { failureCauseOf, parseThrown } from '@stateforge-labs/session-ledger';
import type { Board, Shape } from '#src/recap/domain/board.ts';
import type { Observation } from '#src/recap/domain/fold.ts';
import type { SessionKey, ScopeId } from '#src/recap/domain/ids.ts';
import { workspaceOfTab } from '#src/recap/domain/ids.ts';
import type { Intent } from '#src/recap/domain/intent.ts';
import type { FollowedSession } from '#src/recap/domain/lane.ts';
import type { ClosedLane } from '#src/recap/domain/closures.ts';
import { edgePane, moveFor, parentSplit, targetCols } from '#src/recap/domain/layout.ts';
import type { Axis } from '#src/recap/domain/layout.ts';
import type { Sizing } from '#src/recap/domain/layout.ts';
import type { ClosedLaneDays } from '#src/recap/domain/retention.ts';
import type { ClosureRecorder } from '#src/ports/closed-lanes.ts';
import type { TabRetirement } from '#src/ports/retention.ts';
import type { ColumnPanes } from '#src/ports/columns.ts';
import type { ColumnVisibility } from '#src/ports/column-visibility.ts';
import type { ContextUse } from '@stateforge-labs/session-ledger';
import type { LaneWebRecord, TabViewRecord, TabViewStore } from '#src/ports/tab-views.ts';
import { isUnknown } from '@stateforge-labs/session-ledger';
import { saying } from '#src/recap/domain/saying.ts';
import { must } from '@stateforge-labs/session-ledger';
import { parseText, textOf } from '@stateforge-labs/session-ledger';
import type { Text } from '@stateforge-labs/session-ledger';
import type { Clock, Instant } from '@stateforge-labs/session-ledger';
import { SYSTEM_CLOCK } from '#src/ports/timers.ts';
import type { TabRecaps } from '#src/engine/tab-recaps.ts';
import type { LaneEvents } from './lane-events.ts';
import { countOf, parseCount } from '@stateforge-labs/session-ledger';
import type { Count } from '@stateforge-labs/session-ledger';
import type { Presence } from '#src/recap/domain/presence.ts';

export type Sharing = 'on' | 'off';

export interface LaneDispatchDeps {
    readonly columns: ColumnPanes;
    readonly views: TabViewStore;
    readonly visibility: ColumnVisibility;
    readonly recaps: Pick<TabRecaps, 'turnEnded' | 'flush'>;
    readonly prompts: PaneSource<Text>;
    readonly webs: PaneSource<LaneWebRecord>;
    readonly contexts?: PaneSource<ContextUse>;
    readonly closures: ClosureRecorder;
    readonly retirements?: TabRetirement;
    readonly events: LaneEvents;
    readonly sharing: () => Sharing;
    closedDays(): ClosedLaneDays;
    settled?(lane: FollowedSession): void;
    sizing(): Sizing;
    board(): Board;
    feedback(observation: Observation): void;
    log(line: Text): void;
    readonly clock?: Clock;
}

export interface PaneSource<Found> {
    of(pane: SessionKey): Found | null;
    refresh(lane: FollowedSession): Promise<Presence>;
}

export type ReadPane<Found> = (pane: SessionKey) => Found | null;

export interface Lookups {
    readonly prompts?: ReadPane<Text>;
    readonly webs?: ReadPane<LaneWebRecord>;
    readonly contexts?: ReadPane<ContextUse>;
}

export function viewOf(board: Board, tab: ScopeId, at: Instant, lookups: Lookups = {}): TabViewRecord {
    const { prompts = (): null => null, webs = (): null => null, contexts = (): null => null } = lookups;
    const column = board.columns.get(tab)?.pane;
    return {
        tab,
        column: column === undefined ? null : textOf(column),
        lanes: lanesOf(board, tab).map((lane) => ({
            pane: lane.pane, agent: lane.agent, status: textOf(lane.status), title: lane.title, cwd: lane.cwd === null ? null : textOf(lane.cwd), lastPrompt: prompts(lane.pane), web: webs(lane.pane), context: contexts(lane.pane), since: lane.since,
        })),
        at,
    };
}

const BAR_ROWS = 3;

export class LaneDispatch {
    private readonly deps: LaneDispatchDeps;

    constructor(deps: LaneDispatchDeps) {
        this.deps = deps;
    }

    async send(intent: Intent): Promise<void> {
        switch (intent.kind) {
            case 'open-column':
                await this.open(intent.tab, intent.shape);
                return;
            case 'close-column':
                this.deps.log(must(parseText(`tab ${intent.tab}: closing column ${intent.column}`)));
                await this.shut(intent.tab, intent.column);
                return;
            case 'publish':
                this.publish(intent.tab);
                return;
            case 'read-prompt':
                await this.look(intent.lane);
                return;
            case 'recap':
                this.deps.recaps.turnEnded(intent.tab, intent.lanes, intent.cause);
                return;
            case 'save-hidden':
                this.deps.visibility.writeHidden(intent.state);
                return;
            case 'give-up':
                this.deps.log(must(parseText(`tab ${intent.tab}: column closed ${intent.reopens}x — left closed for a while`)));
                return;
            case 'lane-closed':
                void this.deps.recaps.flush(intent.closed.tab, 'closed');
                this.keep(intent.closed);
                this.announce(intent.closed);
                return;
            case 'tab-gone':
                this.retire(intent.tab, intent.at);
                return;
            default: {
                const exhaustive: never = intent;
                this.deps.log(must(parseText(`unhandled intent ${String(exhaustive)}`)));
            }
        }
    }

    private announce(closed: ClosedLane): void {
        if (this.deps.sharing() !== 'on') {
            return;
        }
        const workspace = workspaceOfTab(closed.tab);
        if (workspace === null) {
            this.deps.log(must(parseText('lane closure not announced (malformed tab id)')));
            return;
        }
        try {
            this.deps.events.inWorkspace(workspace, 'lane-closed', textOf(closed.pane));
        } catch (error) {
            this.deps.log(must(parseText(`lane ${closed.pane}: closure not announced (${failureCauseOf(parseThrown(error))})`)));
        }
    }

    private retire(tab: ScopeId, at: Instant): void {
        try {
            if (this.deps.retirements?.retire(tab, at) === 'retired') {
                this.deps.log(must(parseText(`tab ${tab}: gone from herdr, its tasks are retired`)));
            }
        } catch (error) {
            this.deps.log(must(parseText(`tab ${tab}: tasks not retired (${failureCauseOf(parseThrown(error))})`)));
        }
    }

    private keep(closed: ClosedLane): void {
        if (this.deps.closedDays() === 0) {
            return;
        }
        try {
            this.deps.closures.record(closed);
        } catch (error) {
            this.deps.log(must(parseText(`lane ${closed.pane}: closure not recorded (${failureCauseOf(parseThrown(error))})`)));
        }
    }

    private async look(lane: FollowedSession): Promise<void> {
        const changed = await Promise.all([this.deps.prompts.refresh(lane), this.deps.webs.refresh(lane), this.deps.contexts?.refresh(lane) ?? 'absent']);
        if (changed.includes('present')) {
            this.publish(lane.tab);
        }
        if (lane.status === 'idle' || lane.status === 'done') {
            this.deps.settled?.(lane);
        }
    }

    private publish(tab: ScopeId): void {
        this.deps.views.writeTab(viewOf(this.deps.board(), tab, (this.deps.clock ?? SYSTEM_CLOCK).now(), { prompts: (pane) => this.deps.prompts.of(pane), webs: (pane) => this.deps.webs.of(pane), contexts: (pane) => this.deps.contexts?.of(pane) ?? null }));
    }

    private failed(tab: ScopeId, why: Text): void {
        this.deps.log(must(parseText(`tab ${tab}: column not opened (${why})`)));
        this.deps.feedback({ kind: 'column-failed', tab });
    }

    private async shut(tab: ScopeId, pane: SessionKey): Promise<void> {
        const done = await this.deps.columns.close(pane);
        if (isUnknown(done)) {
            this.deps.log(must(parseText(`tab ${tab}: column not closed (${pane}, ${saying(done.why)})`)));
            this.deps.feedback({ kind: 'column-failed', tab });
        }
    }

    private async open(tab: ScopeId, shape: Shape): Promise<void> {
        const layout = await this.deps.columns.layout(tab);
        if (isUnknown(layout)) {
            this.failed(tab, must(parseText(saying(layout.why))));
            return;
        }
        const axis: Axis = shape === 'side' ? 'right' : 'down';
        const target = edgePane(layout.panes, axis);
        if (target === null) {
            this.failed(tab, must(parseText('the tab has no panes')));
            return;
        }
        const opened = await this.deps.columns.open(tab, textOf(target.paneId), shape);
        if (isUnknown(opened)) {
            this.failed(tab, must(parseText(saying(opened.why))));
            return;
        }
        const cells = shape === 'side' ? targetCols(countOf(layout.width), this.deps.sizing()) : BAR_ROWS;
        const counted = parseCount(cells);
        if (counted.kind === 'ok') {
            await this.narrow(tab, opened.pane, axis, counted.value);
        }
        this.deps.log(must(parseText(`tab ${tab}: column opened (${opened.pane}, ${shape})`)));
        this.deps.feedback({ kind: 'column-opened', tab, pane: opened.pane, shape, at: (this.deps.clock ?? SYSTEM_CLOCK).now() });
    }

    private async narrow(tab: ScopeId, pane: SessionKey, axis: Axis, cells: Count): Promise<void> {
        const after = await this.deps.columns.layout(tab);
        if (isUnknown(after)) {
            return;
        }
        const rect = after.panes.find((placed) => placed.paneId === String(pane))?.rect;
        const split = rect === undefined ? null : parentSplit(after.splits, rect, axis);
        const move = split === null ? null : moveFor(split, cells, axis);
        if (move !== null) {
            await this.deps.columns.resize(pane, move.direction, move.amount);
        }
    }
}
