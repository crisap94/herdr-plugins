import { countOf, instant, textOf, type Count, type Entry, type Instant, type Text } from '@stateforge-labs/session-ledger';
import { extractClaudeOf } from '#src/adapters/transcripts/claude/rows.ts';
import type { Cut } from './recall-types.ts';

export const WINDOW_CHARS: Count = countOf(60_000);
export const MIN_ENTRIES: Count = countOf(6);

const BOUNDARY = /"subtype"\s*:\s*"compact_boundary"/u;
const COMPACT_FLAG = /"isCompactSummary"\s*:\s*true/u;

const lineOf = (entry: Entry): Text => textOf(`${entry.role}: ${entry.text}`);

export function windowOf(entries: readonly Entry[], chars: Count): Text {
    const kept: Text[] = [];
    let room: number = chars;
    for (const entry of entries.toReversed()) {
        const line = lineOf(entry);
        if (room < line.length && kept.length > 0) break;
        kept.push(line);
        room -= line.length + 1;
    }
    return textOf(kept.toReversed().join('\n'));
}

function compactionIn(lines: readonly Text[]): Text | null {
    for (const line of lines) {
        if (!COMPACT_FLAG.test(line)) continue;
        const note = extractClaudeOf([line]).notes.find((each) => each.kind === 'compaction');
        if (note !== undefined) return note.text;
    }
    return null;
}

const lastInstant = (entries: readonly Entry[]): Instant => instant(entries.findLast((entry) => entry.at !== undefined)?.at ?? 1);

export function cutsOf(lines: readonly Text[], session: Text, source: Text = session, chars: Count = WINDOW_CHARS): readonly Cut[] {
    const marks = lines.flatMap((line, at) => (BOUNDARY.test(line) ? [at] : []));
    return marks.flatMap((at, n) => {
        const compaction = compactionIn(lines.slice(at + 1, marks[n + 1] ?? lines.length));
        const before = lines.slice(0, at);
        const entries = extractClaudeOf(before).entries.filter((entry) => entry.queued !== true);
        if (compaction === null || entries.length < MIN_ENTRIES) return [];
        return [{ id: textOf(`${session}@${at}`), source, boundary: countOf(at), at: lastInstant(entries), lines: before, window: windowOf(entries, chars), compaction }];
    });
}
