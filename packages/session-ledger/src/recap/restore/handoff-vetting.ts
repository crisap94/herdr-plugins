import { err, ok, type Result } from '#src/protocol/result.ts';
import type { ForbiddenPatterns } from '#src/recap/domain/forbidden-words.ts';
import type { HandoffText } from './handoff-sanitize.ts';

export interface Forbidden {
    readonly kind: 'forbidden';
}

export function vetHandoffText(text: HandoffText, forbidden: ForbiddenPatterns): Result<HandoffText, Forbidden> {
    return forbidden.word.test(text) || text.search(forbidden.phrases) !== -1 ? err({ kind: 'forbidden' }) : ok(text);
}
