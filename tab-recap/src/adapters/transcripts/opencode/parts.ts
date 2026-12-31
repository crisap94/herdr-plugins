import { isFields } from '@stateforge-labs/herdr-sdk/core';
import { humanText, parseMessage, parsePart } from '@stateforge-labs/harness-adapters/opencode';
import type { OpenCodeMessage, OpenCodePart } from '@stateforge-labs/harness-adapters/opencode';
import type { OpenCodeStore, StoredMessage } from '@stateforge-labs/harness-adapters/opencode/store';
import type { AgentNote, Entry, Mark } from '@stateforge-labs/session-ledger';
import { parseInstant, parseText, type Instant, type Text } from '@stateforge-labs/session-ledger';
import { opencodeObserved } from './context.ts';
import { namedCallOf, toolEntryOf } from '../tool-calls.ts';
import { textOf } from '@stateforge-labs/session-ledger';
import { countOf } from '@stateforge-labs/session-ledger';
import { instant, duration } from '@stateforge-labs/session-ledger';

type PartRole = 'user' | 'assistant';

const createdOf = (message: OpenCodeMessage): Instant | null => (message.createdAt === null ? null : instant(message.createdAt));

function toolResultOf(part: OpenCodePart): Text | null {
    const state = part.row['state'];
    if (!isFields(state)) {
        return null;
    }
    const output = parseText(state['output']);
    if (output.kind === 'ok' && output.value.trim() !== '') {
        return output.value;
    }
    const error = parseText(state['error']);
    if (error.kind === 'ok' && error.value.trim() !== '') {
        return error.value;
    }
    return null;
}

function partEntry(role: PartRole, part: OpenCodePart, at: Instant | undefined): Entry | null {
    const when = at === undefined ? {} : { at };
    const text = humanText(part);
    if (text !== null) {
        return { role: role === 'user' ? 'user' : 'agent', text: textOf(text), ...when };
    }
    if (part.partType !== 'tool') {
        return null;
    }
    const entry = toolEntryOf(namedCallOf('opencode', textOf(part.tool ?? 'tool'), part.input), at ?? null);
    const result = toolResultOf(part);
    return result === null ? entry : { ...entry, result };
}

function markOf(message: OpenCodeMessage): Mark {
    const [created, completed] = [message.createdAt, message.completedAt];
    const tokens = opencodeObserved({ ...message, role: 'assistant' })?.tokens;
    return { kind: 'compacted', at: createdOf(message), ...(tokens === undefined ? {} : { tokensBefore: countOf(tokens) }), ...(created === null || completed === null || completed < created ? {} : { tookMs: duration(completed - created) }) };
}

export interface Parts { readonly entries: readonly Entry[]; readonly notes: readonly AgentNote[]; readonly marks: readonly Mark[] }

export function partsOf(store: Pick<OpenCodeStore, 'partsOf'>, message: StoredMessage): Parts {
    const parsed = parseMessage(message.data);
    const info = parsed.ok ? parsed.record : null;
    const role = info?.role === 'user' ? 'user' : 'assistant';
    const entries = store.partsOf(message.id).flatMap((raw) => {
        const part = parsePart(raw);
        if (!part.ok) {
            return [];
        }
        const started = parseInstant(part.record.startedAt ?? info?.createdAt);
        const entry = partEntry(role, part.record, started.kind === 'ok' ? started.value : undefined);
        return entry === null ? [] : [entry];
    });
    if (info === null || !info.isCompaction) {
        return { entries, notes: [], marks: [] };
    }
    const text = entries.filter((entry) => entry.role === 'agent').map((entry) => entry.text).join('\n').trim();
    return { entries: [], notes: text === '' ? [] : [{ kind: 'compaction', at: createdOf(info), text: textOf(text) }], marks: text === '' ? [] : [markOf(info)] };
}
