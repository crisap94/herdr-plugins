export interface DaemonAnswer {
    readonly ok: boolean;
    readonly status: number;
    readonly text: string;
}
export declare function compactRoute(tab: string, terminal: string, note: string): string;
export declare function replyRoute(tab: string, terminal: string, need: string, text: string): string;
export declare function typingReason(res: DaemonAnswer | null): string | null;
