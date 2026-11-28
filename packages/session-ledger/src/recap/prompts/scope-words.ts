import { textOf, type Text } from '#src/recap/domain/text.ts';

export interface ScopeWords {
    readonly scope: Text;
    readonly unit: Text;
    readonly thread: Text;
    readonly example: Text;
}

const KEYS: readonly (keyof ScopeWords)[] = ['scope', 'unit', 'thread', 'example'];

export function filledWith(text: Text, words: ScopeWords): Text {
    let filled: Text = text;
    for (const key of KEYS) {
        filled = textOf(filled.split(`{{${key}}}`).join(words[key]));
    }
    return filled;
}
