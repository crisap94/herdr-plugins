export interface DaemonAnswer {
    readonly ok: boolean;
    readonly status: number;
    readonly text: string;
}
export declare function compactBody(tab: string, terminal: string, note: string): { readonly tab: string; readonly pane: string; readonly note: string };
export declare function replyRoute(tab: string, need: string): string;
export declare function typingReason(res: DaemonAnswer | null): string | null;
