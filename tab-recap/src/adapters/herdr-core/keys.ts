import { textOf, type Text } from '@stateforge-labs/session-ledger';
import type { CompactionPiece } from '#src/recap/domain/compaction-plan.ts';
import { HC_KEYABLE } from '../desktop/constants.ts';

export const HC_ENTER: readonly Text[] = [textOf('enter')];

export function keysOf(word: CompactionPiece): readonly Text[] | null {
    const characters = Array.from(word);
    return characters.every((character) => HC_KEYABLE.test(character)) ? characters.map((character) => textOf(character === ' ' ? 'space' : character)) : null;
}
