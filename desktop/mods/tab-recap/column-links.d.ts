export interface Web {
    readonly base: string;
    readonly branch: string | null;
    readonly forge: 'gitlab' | 'github';
}

interface Segment {
    readonly text: string;
    readonly url?: string;
}

export declare function linkify(text: string, contexts: readonly (Web | null | undefined)[]): Segment[];

export declare function displayLinks(text: string, contexts: readonly (Web | null | undefined)[], short: boolean): { readonly pieces: readonly Segment[]; readonly fileTip: string | null };
