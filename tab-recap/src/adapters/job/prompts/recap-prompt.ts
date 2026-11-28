import { fitBytes, unfenced } from '@stateforge-labs/harness-adapters/text';

import type { RecapRequest } from '@stateforge-labs/session-ledger';
import { must } from '@stateforge-labs/session-ledger';
import { parseCount, type Count } from '@stateforge-labs/session-ledger';
import { parseText, type Text } from '@stateforge-labs/session-ledger';
import { recapInstructions, writerAsk, writerContext, type ScopeWords } from '@stateforge-labs/session-ledger';
import { TAB_WORDS } from './scope-words.ts';

export const instructions = (request: Parameters<typeof recapInstructions>[0], words: ScopeWords = TAB_WORDS): Text => recapInstructions(request, words);

export function unfencedText(markdown: Text): Text {
    return must(parseText(unfenced(markdown)));
}

export function messageText(request: RecapRequest): Text {
    return must(parseText(writerContext(request)));
}

export function promptText(request: RecapRequest): Text {
    return must(parseText(`${messageText(request)}\n\n${instructions(request)}`));
}

export const ARGV_BYTES: Count = must(parseCount(120_000));

export function fitText(text: Text, max: Count): Text {
    return must(parseText(fitBytes(text, max)));
}

export function argvText(request: RecapRequest): Text {
    const call = writerAsk(request, ARGV_BYTES, TAB_WORDS);
    return must(parseText(`${call.input}\n\n${call.instructions}`));
}
