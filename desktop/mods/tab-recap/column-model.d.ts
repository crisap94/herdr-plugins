import type { Prompt, Section } from "./column-content.js";
import type { Web } from "./column-links.js";

export interface LayoutNode {
    readonly id?: string;
    readonly hidden?: boolean;
    readonly type?: string;
    readonly active?: string;
    readonly content?: { readonly mod?: string; readonly props?: { readonly role?: string } };
    readonly children?: readonly LayoutNode[];
}

interface Tab {
    readonly id: string;
    readonly name: string;
    readonly active?: boolean;
}

interface Pane {
    readonly pane: string;
    readonly tab: string;
    readonly focused?: boolean;
    readonly terminal: string | null;
    readonly status: string | null;
    readonly title?: string;
    readonly name?: string | null;
    readonly app?: string | null;
    readonly branch?: string | null;
    readonly program?: { readonly agent: boolean; readonly name: string };
}

interface Space {
    readonly id: string;
    readonly active?: boolean;
    readonly tabs: readonly Tab[];
}

interface Focused {
    readonly space?: string | null;
    readonly tab: string;
    readonly pane: string | null;
    readonly terminal?: string | null;
    readonly shown?: string | null;
    readonly agent?: string | null;
}

interface Agent {
    readonly address: string;
    readonly tab: string;
    readonly pane: string;
    readonly status: string;
    readonly title?: string;
    readonly pane_name?: string | null;
}

export interface ColumnFocus {
    readonly tab: Tab | undefined;
    readonly pane: Pane | undefined;
    readonly live: readonly Pane[];
}

interface Lane {
    readonly name?: string;
    readonly status?: string;
    readonly contextPercent?: number | null;
}

interface IndexRow {
    readonly tab: string;
    readonly recapAt?: number | null;
    readonly hintPercent?: number | null;
    readonly needs?: number;
    readonly headline?: string;
    readonly status?: string;
    readonly writing?: string;
    readonly lanes: readonly (Lane & { readonly terminal: string })[];
}

interface LaneNote {
    readonly kind: 'alert' | 'git' | 'token' | 'extension';
    readonly mark: string;
    readonly label: string;
    readonly at: number | null;
    readonly details: readonly string[];
}

interface CompactionHint {
    readonly percent: number;
    readonly window: number;
}

interface CompactionStage {
    readonly text: string;
}

interface GitNote {
    readonly branch: string | null;
    readonly ahead: number;
    readonly changed: number;
}

interface ColumnLane {
    readonly id: string;
    readonly name: string;
    readonly status: string;
    readonly agent: string;
    readonly fromScreen: boolean;
    readonly jump: string | null;
    readonly focused: boolean;
    readonly prompt: Prompt;
    readonly branch: string;
    readonly context: number | null;
    readonly hint: CompactionHint | null;
    readonly stage: CompactionStage | null;
    readonly git: GitNote | null;
    readonly notes: readonly LaneNote[];
    readonly web: Web | null;
}

interface Group {
    readonly id: string | null;
    readonly lanes: readonly ColumnLane[];
    readonly task: string | null;
    readonly sections: readonly Section[];
}

interface Metadata {
    readonly at: number | null;
    readonly backend: string | null;
    readonly writing: boolean;
    readonly legacy: boolean;
    readonly stale: { readonly daemon: string | null; readonly plugin: string | null } | null;
}

interface Snapshot {
    readonly tab: string;
    readonly state: 'ok';
    readonly groups: readonly Group[];
    readonly meta: Metadata;
    readonly warnings: readonly string[];
    readonly error: string | null;
    readonly harness: readonly string[];
}

interface UnavailableSnapshot {
    readonly tab: string;
    readonly state: 'missing' | 'unreadable' | 'newer';
}

type Recap = Snapshot | UnavailableSnapshot;

interface ColumnSnapshot {
    readonly recap: Recap;
    readonly revision: number | null;
    readonly ready: boolean;
    readonly stale: boolean;
    readonly writing: boolean;
    readonly error: string | null;
    readonly warnings: readonly string[] | null;
}

interface ColumnSource {
    readonly indexState: 'loading' | 'ready' | 'missing' | 'unreadable';
    readonly daemon: 'running' | 'down' | null;
    readonly scope: string | null;
    readonly snapshot: ColumnSnapshot | null;
    readonly pending?: boolean;
}

interface Column {
    readonly tab: Tab | undefined;
    readonly recapTab: string | null;
    readonly groups: readonly Group[];
    readonly lanes: number;
    readonly needs: number;
    readonly empty: 'noAgent' | 'noRecap' | 'unfollowed' | 'noIndex' | 'loading' | 'unreadable' | 'newer' | null;
    readonly stale: boolean;
    readonly notice: 'down' | 'noIndexRead' | null;
    readonly loading: boolean;
    readonly headline: string;
    readonly indexStatus: string | null;
    readonly meta: Metadata | null;
    readonly error: string | null;
    readonly harness: readonly string[];
    readonly warnings: readonly string[];
}

export declare function columnShown(node: LayoutNode | null | undefined): boolean;
export declare function columnFocus(focus: Focused | null, panes: readonly Pane[], spaces: readonly Space[], previous?: string | null, agents?: readonly Agent[]): ColumnFocus;
export declare function columnTarget(focus: ColumnFocus, rows: readonly IndexRow[]): IndexRow | undefined;
export declare function columnHasBody(recap: unknown): boolean;
export declare function columnRecap(doc: unknown): Snapshot | null;
export declare function columnSnapshot(scope: string, entry: { readonly state: Snapshot["state"] | UnavailableSnapshot["state"]; readonly doc: unknown }, previous?: ColumnSnapshot | null): ColumnSnapshot;
export declare function columnOf(focus: ColumnFocus, rows: readonly IndexRow[], source: ColumnSource | null): Column;
