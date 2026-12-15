export interface Prompt {
    readonly full: string;
    readonly preview: string;
    readonly sender: string | null;
}

export interface Section {
    readonly key: string;
    readonly label: string;
    readonly lines: readonly { readonly text: string; readonly bullet: boolean; readonly selected?: string; readonly fact?: string | null }[];
}

interface Task {
    readonly id?: string;
    readonly name?: string;
    readonly sections?: Readonly<Record<string, unknown>>;
    readonly markdown?: string;
}

interface Grouping {
    readonly tasks: readonly Task[];
    readonly groups?: readonly { readonly task: string | null; readonly lanes: readonly string[] }[];
}

export declare function groupsOf<Lane extends { readonly pane: string }>(doc: Grouping, lanes: readonly Lane[]): { readonly lanes: readonly Lane[]; readonly task: Task | null; readonly sections: readonly Section[] }[];
export declare function unescapeMarkdown(text: string): string;
export declare function localPaths(text: string): string;
export declare function promptOf(raw: unknown): Prompt;
export declare function texts(value: unknown): string[];
export declare const COLUMN_DASH: "—";
