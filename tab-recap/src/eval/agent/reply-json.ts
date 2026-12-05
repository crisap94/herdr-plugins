import { textOf, type Text } from '@stateforge-labs/session-ledger';
import { parseLine, type Row } from '#src/adapters/transcripts/jsonl.ts';

const FENCE = /^```[a-z]*\n?|\n?```$/gu;

export function objectIn(reply: Text): Row | null {
    const bare = textOf(reply.trim().replaceAll(FENCE, '').trim());
    const whole = parseLine(bare);
    if (whole !== null) return whole;
    const first = bare.indexOf('{');
    const last = bare.lastIndexOf('}');
    return first < 0 || last <= first ? null : parseLine(textOf(bare.slice(first, last + 1)));
}
