import type { Count } from '#src/contract/kernel.ts';
import type { RecapRequest } from '#src/ports/summarizer.ts';
import { TRANSCRIPT_BUDGET, writerContext } from '#src/recap/application/writer-context.ts';
import { brand } from '#src/recap/domain/brand.ts';
import type { Text } from '#src/recap/domain/text.ts';
import { recapInstructions } from './recap-instructions.ts';
import type { ScopeWords } from './scope-words.ts';

export interface WriterAsk {
    readonly instructions: Text;
    readonly input: Text;
}

const ENCODER = new TextEncoder();
const count = brand<number, 'Count'>;
const MIN_BUDGET = 500;

const bytesOf = (text: Text): Count => count(ENCODER.encode(text).byteLength);

export function writerAsk(request: RecapRequest, limit: Count | null, words: ScopeWords): WriterAsk {
    const rules = recapInstructions(request, words);
    if (limit === null) {
        return { instructions: rules, input: writerContext(request, TRANSCRIPT_BUDGET) };
    }
    let budget: Count = TRANSCRIPT_BUDGET;
    let input: Text = writerContext(request, budget);
    while (bytesOf(input) + bytesOf(rules) > limit && budget > 0) {
        budget = count(budget < MIN_BUDGET ? 0 : Math.floor(budget / 2));
        input = writerContext(request, budget);
    }
    return { instructions: rules, input };
}
