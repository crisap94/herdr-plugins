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
