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
}

interface Pane {
    readonly pane: string;
    readonly tab: string;
    readonly terminal: string | null;
    readonly status: string | null;
    readonly title?: string;
    readonly name?: string | null;
    readonly program?: { readonly agent: boolean; readonly name: string };
}

export interface ColumnFocus {
    readonly tab: Tab | undefined;
    readonly pane: Pane | undefined;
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
    readonly lanes: readonly (Lane & { readonly terminal: string })[];
}

type SectionKey = 'needs' | 'goal' | 'now' | 'next' | 'done' | 'decisions' | 'links';
type ListSection = Exclude<SectionKey, 'goal'>;

interface Section {
    readonly key: SectionKey;
    readonly lines: readonly string[];
}

interface Fact {
    readonly id: string;
    readonly text: string;
    readonly state: string;
    readonly section?: string;
    readonly firstAt: number;
    readonly lastAt?: number;
    readonly closedWhy?: string | null;
    readonly ref?: string | null;
    readonly spans?: readonly { readonly url?: string }[] | null;
}

interface Task {
    readonly id?: string;
    readonly sections?: Partial<Readonly<Record<ListSection, readonly string[]>>> & { readonly goal?: string };
    readonly regions?: Partial<Readonly<Record<SectionKey, readonly string[]>>>;
    readonly facts?: readonly Fact[];
}

interface Document {
    readonly version: number;
    readonly tab: string;
    readonly compactHint?: number | null;
    readonly groups?: readonly { readonly task: string | null; readonly lanes: readonly string[] }[];
    readonly lanes?: readonly (Lane & {
        readonly pane: string;
        readonly agent?: string;
        readonly heading?: string;
        readonly title?: string | null;
        readonly compaction?: { readonly hint?: { readonly percent: number } | null };
    })[];
    readonly tasks?: readonly Task[];
}

interface Snapshot {
    readonly tab: string;
    readonly terminal: string;
    readonly sections: readonly Section[];
    readonly lane: Lane | null;
    readonly hint: number | null;
    readonly state?: 'missing' | 'unreadable' | 'newer';
}

interface ColumnSource {
    readonly indexState: 'loading' | 'ready' | 'missing' | 'unreadable';
    readonly daemon: 'running' | 'down' | null;
    readonly recap: Snapshot | null;
}

interface Column {
    readonly tab: Tab | undefined;
    readonly empty: 'noAgent' | 'noRecap' | 'unfollowed' | 'down' | 'loading' | 'unreadable' | 'newer' | null;
    readonly status?: string;
    readonly agent?: string;
    readonly context?: number | null;
    readonly hint?: number;
    readonly sections?: readonly Section[];
}

export declare function columnShown(node: LayoutNode | null | undefined): boolean;
export declare function columnFocus(focus: { readonly space: string; readonly tab: string; readonly pane: string | null } | null, panes: readonly Pane[], spaces: readonly { readonly id: string; readonly tabs: readonly Tab[] }[]): ColumnFocus;
export declare function columnRecap(doc: Document | null, terminal: string): Snapshot | null;
export declare function columnOf(focus: ColumnFocus, rows: readonly IndexRow[], source: ColumnSource | null): Column;
