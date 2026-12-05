import { causeOf, duration, err, failureCauseOf, must, parseNonEmptyText, parseText, parseThrown, textOf, unknown, type Duration, type Instant, type NonEmptyText, type ParseFailure, type Result, type Text } from '@stateforge-labs/session-ledger';
import type { RemoteFile, RemoteGui } from '#src/ports/remote-gui.ts';
import type { Timers, Cancel } from '#src/ports/timers.ts';
import type { TabLaneRecord } from '#src/ports/tab-views.ts';
import { guiFileName, parseGuiIndex, parseGuiTab, type GuiIndex, type GuiIndexRow, type GuiTab } from '#src/recap/domain/gui-tab.ts';
import { parsePaneId, parseTabId, type ScopeId } from '#src/recap/domain/ids.ts';
import type { SeenLane } from '#src/recap/domain/lane.ts';
import type { Flag } from '#src/recap/domain/gui-tab-parts.ts';
import type { Presence } from '#src/recap/domain/presence.ts';
import { remoteLaneOf } from '#src/recap/domain/remote-lane.ts';
import { tryLaneFrom } from '#src/recap/domain/lane.ts';
import type { RemoteSide } from './gui-remote-merge.ts';

export interface RemoteRecapsDeps {
    readonly gui: RemoteGui;
    readonly lanes: () => readonly SeenLane[];
    readonly path: NonEmptyText;
    readonly now: () => Instant;
    readonly timers: Timers;
    readonly log: (line: NonEmptyText) => void;
    readonly changed: (tab: ScopeId) => void;
    readonly shown: (tab: ScopeId) => Presence;
    readonly every?: Duration;
    readonly timeout?: Duration;
}

interface TabCopy {
    readonly doc: GuiTab;
    readonly row: GuiIndexRow;
    readonly readAt: Instant;
}

interface Machine {
    readonly copies: Map<ScopeId, TabCopy>;
    readonly failed: Set<ScopeId>;
    readonly logged: Set<NonEmptyText>;
    unreachable: Presence;
    running: Promise<void> | null;
    again: Presence;
}

interface LaneRow {
    readonly tab: ScopeId;
    readonly machine: NonEmptyText;
    readonly record: TabLaneRecord;
}

const EVERY = duration(60_000);
const TIMEOUT = duration(15_000);
const SEPARATOR = '/';
const INDEX_FILE_NAME = must(parseNonEmptyText('index.json'));

const recordOf = (lane: SeenLane): TabLaneRecord | null => {
    const followed = tryLaneFrom(lane);
    return followed === null ? null : { pane: followed.pane, agent: followed.agent, status: textOf(followed.status), title: followed.title, cwd: lane.cwd ?? null };
};

const tabOfLane = (lane: SeenLane): ScopeId | null => {
    const tab = parseTabId(lane.tabId);
    return tab.kind === 'ok' ? tab.value : null;
};

const machineOfLane = (lane: SeenLane): NonEmptyText | null => {
    const pane = parsePaneId(lane.paneId);
    return pane.kind === 'ok' ? remoteLaneOf(pane.value)?.machine ?? null : null;
};

const staleOf = (state: Machine, tab: ScopeId): Presence => (state.unreachable === 'present' || state.failed.has(tab) ? 'present' : 'absent');

function indexOf(text: Text): Result<GuiIndex, ParseFailure> {
    try {
        return parseGuiIndex(JSON.parse(text));
    } catch {
        return err({ kind: 'not-a-row' });
    }
}

function tabDocumentOf(text: Text): Result<GuiTab, ParseFailure> {
    try {
        return parseGuiTab(JSON.parse(text));
    } catch {
        return err({ kind: 'not-a-row' });
    }
}

export class RemoteRecaps {
    private readonly deps: RemoteRecapsDeps;
    private readonly machines = new Map<NonEmptyText, Machine>();
    private ticking: Cancel | null = null;

    constructor(deps: RemoteRecapsDeps) {
        this.deps = deps;
    }

    start(): void {
        this.ticking ??= this.deps.timers.every(this.deps.every ?? EVERY, () => { this.tick(); });
    }

    close(): void {
        this.ticking?.();
        this.ticking = null;
    }

    hasLanes(tab: ScopeId): Presence {
        return this.laneRows().some((row) => row.tab === tab) ? 'present' : 'absent';
    }

    sidesOf(tab: ScopeId): readonly RemoteSide[] {
        const found = new Map<NonEmptyText, TabLaneRecord[]>();
        for (const row of this.laneRows().filter((each) => each.tab === tab)) {
            found.set(row.machine, [...(found.get(row.machine) ?? []), row.record]);
        }
        return [...found].map(([machine, lanes]) => this.sideOf(machine, tab, lanes));
    }

    private sideOf(machine: NonEmptyText, tab: ScopeId, lanes: readonly TabLaneRecord[]): RemoteSide {
        const state = this.machines.get(machine);
        const copy = state?.copies.get(tab);
        const stale: Flag = state !== undefined && staleOf(state, tab) === 'present' ? 'yes' : 'no';
        return copy === undefined ? { machine, lanes, doc: null, row: null, readAt: null, stale } : { machine, lanes, doc: copy.doc, row: copy.row, readAt: copy.readAt, stale };
    }

    touch(tab: ScopeId): void {
        if (this.deps.shown(tab) === 'absent') { return; }
        for (const machine of new Set(this.laneRows().filter((row) => row.tab === tab).map((row) => row.machine))) {
            void this.refresh(machine);
        }
    }

    tick(): void {
        const shown = this.laneRows().filter((row) => this.deps.shown(row.tab) === 'present');
        for (const machine of new Set(shown.map((row) => row.machine))) {
            void this.refresh(machine);
        }
    }

    refresh(machine: NonEmptyText): Promise<void> {
        const state = this.stateOf(machine);
        if (state.running !== null) {
            state.again = 'present';
            return state.running;
        }
        state.running = this.cycle(machine, state).finally(() => {
            state.running = null;
            if (state.again === 'present') {
                state.again = 'absent';
                void this.refresh(machine);
            }
        });
        return state.running;
    }

    private laneRows(): readonly LaneRow[] {
        return this.deps.lanes().flatMap((lane) => {
            const tab = tabOfLane(lane);
            const machine = machineOfLane(lane);
            const record = recordOf(lane);
            return tab === null || machine === null || record === null ? [] : [{ tab, machine, record }];
        });
    }

    private stateOf(machine: NonEmptyText): Machine {
        const held = this.machines.get(machine);
        if (held !== undefined) { return held; }
        const fresh: Machine = { copies: new Map(), failed: new Set(), logged: new Set(), unreachable: 'absent', running: null, again: 'absent' };
        this.machines.set(machine, fresh);
        return fresh;
    }

    private tabsOf(machine: NonEmptyText): readonly ScopeId[] {
        return [...new Set(this.laneRows().filter((row) => row.machine === machine && this.deps.shown(row.tab) === 'present').map((row) => row.tab))];
    }

    private logOnce(state: Machine, line: NonEmptyText): void {
        if (state.logged.has(line)) { return; }
        state.logged.add(line);
        this.deps.log(line);
    }

    private async fetch(machine: NonEmptyText, name: NonEmptyText): Promise<RemoteFile> {
        const path = must(parseNonEmptyText(`${this.deps.path}${SEPARATOR}${name}`));
        const limit = this.deps.timeout ?? TIMEOUT;
        const cancels: Cancel[] = [];
        const late = new Promise<RemoteFile>((resolve) => { cancels.push(this.deps.timers.after(limit, () => { resolve(unknown({ why: 'timeout', after: limit })); })); });
        try {
            return await Promise.race([this.deps.gui.read(machine, path), late]);
        } catch (failure) {
            return unknown({ why: 'unreachable', detail: causeOf(must(parseText(failureCauseOf(parseThrown(failure))))) });
        } finally {
            cancels.forEach((cancel) => { cancel(); });
        }
    }

    private async cycle(machine: NonEmptyText, state: Machine): Promise<void> {
        const tabs = this.tabsOf(machine);
        const rows = await this.indexOf(machine, state);
        if (rows === null) {
            this.setReachable(state, tabs, 'present');
            return;
        }
        this.setReachable(state, tabs, 'absent');
        for (const tab of tabs) {
            await this.copyTab(machine, state, tab, rows.find((row) => row.tab === tab) ?? null);
        }
    }

    private setReachable(state: Machine, tabs: readonly ScopeId[], unreachable: Presence): void {
        if (state.unreachable === unreachable) { return; }
        state.unreachable = unreachable;
        tabs.forEach((tab) => { this.deps.changed(tab); });
    }

    private async indexOf(machine: NonEmptyText, state: Machine): Promise<readonly GuiIndexRow[] | null> {
        const file = await this.fetch(machine, INDEX_FILE_NAME);
        if (file.kind !== 'file') {
            this.logOnce(state, must(parseNonEmptyText(`remote ${machine}: index not read (${file.why.why})`)));
            return null;
        }
        const parsed = indexOf(file.text);
        if (parsed.kind === 'err') {
            this.logOnce(state, must(parseNonEmptyText(`remote ${machine}: index is not a version 1 index, ignored`)));
            return null;
        }
        return parsed.value;
    }

    private async copyTab(machine: NonEmptyText, state: Machine, tab: ScopeId, row: GuiIndexRow | null): Promise<void> {
        if (row === null) {
            if (state.copies.delete(tab) || state.failed.delete(tab)) { this.deps.changed(tab); }
            return;
        }
        if (state.copies.get(tab)?.row.at === row.at && !state.failed.has(tab)) { return; }
        await this.read(machine, state, tab, row);
        this.deps.changed(tab);
    }

    private async read(machine: NonEmptyText, state: Machine, tab: ScopeId, row: GuiIndexRow): Promise<void> {
        const file = await this.fetch(machine, guiFileName(tab));
        const parsed = file.kind === 'file' ? tabDocumentOf(file.text) : null;
        if (parsed === null || parsed.kind === 'err') {
            this.logOnce(state, must(parseNonEmptyText(`remote ${machine}: tab ${tab} not read (${file.kind === 'file' ? 'not a version 2 document, ignored' : file.why.why})`)));
            state.failed.add(tab);
            return;
        }
        state.failed.delete(tab);
        state.copies.set(tab, { doc: parsed.value, row, readAt: this.deps.now() });
    }
}
