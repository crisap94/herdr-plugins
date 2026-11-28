import type { Text } from './text.ts';

export interface ForbiddenVocabulary {
    readonly words: readonly Text[];
    readonly phrases: readonly Text[];
}

export interface ForbiddenPatterns {
    readonly word: RegExp;
    readonly words: RegExp;
    readonly phrases: RegExp;
}

type PatternFlags = 'iu' | 'giu';

const NOTHING = '[^\\s\\S]';

function patternOf(entries: readonly Text[], flags: PatternFlags): RegExp {
    return new RegExp(entries.length === 0 ? NOTHING : `\\b(${entries.join('|')})\\b`, flags);
}

export function forbiddenPatternsOf(vocabulary: ForbiddenVocabulary): ForbiddenPatterns {
    return { word: patternOf(vocabulary.words, 'iu'), words: patternOf(vocabulary.words, 'giu'), phrases: patternOf(vocabulary.phrases, 'giu') };
}
