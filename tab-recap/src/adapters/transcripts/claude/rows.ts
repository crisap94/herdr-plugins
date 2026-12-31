import type { ClaudeCompact, ClaudeRecord } from '@stateforge-labs/harness-adapters/claude';
import * as claude from '@stateforge-labs/harness-adapters/claude';
import { countOf, duration, hasMemoryMarker, instant, isMemoryToolName, markMemoryEntry, must, parseText, textOf, type AgentNote, type Chunk, type Entry, type Instant, type Mark, type Text } from '@stateforge-labs/session-ledger';
import { namedCallOf, toolEntryOf } from '../tool-calls.ts';

const AWAY_SUBTYPE = claude.ClaudeSystemSubtype.enum['away_summary'];

interface Meta {
    title: Text | null;
    lastPrompt: Text | null;
    harnessRecap: Text | null;
}

function awayOf(record: ClaudeRecord): Text | null {
    return record.kind === 'system' && record.subtype === AWAY_SUBTYPE && record.content !== null ? must(parseText(record.content)) : null;
}

function compactRecapOf(record: ClaudeRecord): Text | null {
    if (record.kind !== 'user' || !record['isCompactSummary']) {
        return null;
    }
    const text = record.text.trim();
    return text === '' ? null : must(parseText(text));
}

const atOf = (record: ClaudeRecord): Instant | null => (record.at === null ? null : instant(record.at));

function compactedMark(record: ClaudeRecord, compact: ClaudeCompact): Mark {
    return {
        kind: 'compacted',
        at: atOf(record),
        ...(compact.preTokens === null ? {} : { tokensBefore: countOf(compact.preTokens) }),
        ...(compact.postTokens === null ? {} : { tokensAfter: countOf(compact.postTokens) }),
        ...(compact.durationMs === null ? {} : { tookMs: duration(compact.durationMs) }),
        ...(compact.trigger === null ? {} : { trigger: compact.trigger }),
    };
}

function noteMeta(record: ClaudeRecord, meta: Meta): void {
    if (record.kind === 'ai-title' && record.title !== '') {
        meta.title = must(parseText(record.title));
    }
    if (record.kind === 'last-prompt' && record.prompt !== '') {
        meta.lastPrompt = must(parseText(claude.unwrapPastedContent(record.prompt)));
    }
    meta.harnessRecap = awayOf(record) ?? meta.harnessRecap;
}

function agentEntries(record: ClaudeRecord, memoryToolIds: Set<Text>): Entry[] {
    if (record.kind !== 'assistant' || record.sidechain) {
        return [];
    }
    const entries: Entry[] = [];
    const at = record.at === null ? {} : { at: instant(record.at) };
    for (const block of record.blocks) {
        if (block.kind === 'text' && block.text.trim() !== '') {
            entries.push(markMemoryEntry({ role: 'agent', text: textOf(block.text), ...at }));
        } else if (block.kind === 'tool_use') {
            if (isMemoryToolName(textOf(block.name)) && block.id !== null) {
                memoryToolIds.add(textOf(block.id));
            }
            entries.push(toolEntryOf(namedCallOf('claude', textOf(block.name), block.input), atOf(record)));
        }
    }
    return entries;
}

function memoryResultEntries(record: ClaudeRecord, memoryToolIds: ReadonlySet<Text>): Entry[] {
    if (record.kind !== 'user') {
        return [];
    }
    const at = record.at === null ? {} : { at: instant(record.at) };
    const entries: Entry[] = [];
    for (const block of record.blocks) {
        if (block.kind !== 'tool_result') {
            continue;
        }
        const fromMemoryTool = block.toolUseId !== null && memoryToolIds.has(textOf(block.toolUseId));
        if (fromMemoryTool || hasMemoryMarker(textOf(block.text))) {
            entries.push({ role: 'tool', kind: 'memory', text: textOf(block.text), ...at });
        }
    }
    return entries;
}

function entriesOf(record: ClaudeRecord, memoryToolIds: Set<Text>): Entry[] {
    const prompt = claude.humanPrompt(record);
    const at = record.at === null ? {} : { at: instant(record.at) };
    const user: Entry[] = prompt === null ? [] : [markMemoryEntry({ role: 'user', text: textOf(prompt), ...at, ...(record.kind === 'attachment' ? { queued: true } : {}) })];
    return [...user, ...memoryResultEntries(record, memoryToolIds), ...agentEntries(record, memoryToolIds)];
}

function notesOf(record: ClaudeRecord): AgentNote[] {
    const notes: AgentNote[] = [];
    const away = awayOf(record);
    const compacted = compactRecapOf(record);
    if (away !== null) {
        notes.push({ kind: 'away_summary', at: atOf(record), text: away });
    }
    if (compacted !== null) {
        notes.push({ kind: 'compaction', at: atOf(record), text: compacted });
    }
    return notes;
}

function marksOf(record: ClaudeRecord): Mark[] {
    const compact = claude.compactBoundary(record);
    if (compact !== null) {
        return [compactedMark(record, compact)];
    }
    return claude.compactionFailed(record) ? [{ kind: 'compaction-failed', at: atOf(record) }] : [];
}

export function extractClaudeOf(lines: readonly Text[]): Omit<Chunk, 'kind' | 'position' | 'grew'> {
    const meta: Meta = { title: null, lastPrompt: null, harnessRecap: null };
    const entries: Entry[] = [];
    const notes: AgentNote[] = [];
    const marks: Mark[] = [];
    const memoryToolIds = new Set<Text>();
    for (const record of claude.readClaudeRecords(lines).records) {
        noteMeta(record, meta);
        entries.push(...entriesOf(record, memoryToolIds));
        notes.push(...notesOf(record));
        marks.push(...marksOf(record));
    }
    return { entries, notes, marks, ...meta };
}
