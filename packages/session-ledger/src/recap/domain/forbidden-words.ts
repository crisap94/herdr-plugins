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

export function forbiddenPatternsOf(vocabulary: ForbiddenVocabulary): ForbiddenPatterns {
    const wordAlternation = `\\b(${vocabulary.words.join('|')})\\b`;
    const phraseAlternation = `\\b(${vocabulary.phrases.join('|')})\\b`;
    return { word: new RegExp(wordAlternation, 'iu'), words: new RegExp(wordAlternation, 'giu'), phrases: new RegExp(phraseAlternation, 'giu') };
}
