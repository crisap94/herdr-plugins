import { err, ok } from '@stateforge-labs/session-ledger';
import type { Result } from '@stateforge-labs/session-ledger';
import { exchangeName, requestId, toolName, type ExchangeName, type Refusal, type RequestId, type ToolName } from '@stateforge-labs/herdr-sdk/pane-tokens';
import { outcomeOf } from '#src/recap/domain/ask-outcome.ts';
import type { AskOutcome } from '#src/recap/domain/ask-outcome.ts';
import { parsePaneId } from '#src/recap/domain/ids.ts';
import type { SessionKey } from '#src/recap/domain/ids.ts';
import type { ParseFailure } from '@stateforge-labs/session-ledger';
import { parseText } from '@stateforge-labs/session-ledger';
import type { Text } from '@stateforge-labs/session-ledger';
import { parseInstant } from '@stateforge-labs/session-ledger';
import type { Instant } from '@stateforge-labs/session-ledger';

export const LOCAL_REQUESTER = 'cli';

export type Requester = ToolName | typeof LOCAL_REQUESTER;

export interface AskEntry {
    readonly exchange: ExchangeName;
    readonly requester: Requester;
    readonly id: RequestId;
    readonly pane: SessionKey;
    readonly at: Instant;
    readonly ref: Text | null;
    readonly outcome: AskOutcome | null;
}

export interface AskDraft {
    readonly exchange: ExchangeName;
    readonly requester: Requester;
    readonly id: RequestId;
    readonly pane: SessionKey;
    readonly at: Instant;
    readonly ref: Text | null;
}

export interface AskKey {
    readonly exchange: ExchangeName;
    readonly id: RequestId;
    readonly pane: SessionKey;
}

export interface AskIdentity {
    readonly exchange: ExchangeName;
    readonly requester: Requester;
    readonly id: RequestId;
}

export type AskSighting = 'seen' | 'unseen';

export interface AskBook {
    seen(exchange: ExchangeName, requester: Requester, id: RequestId): AskSighting;
    lookup(exchange: ExchangeName, requester: Requester, id: RequestId): AskEntry | null;
    record(ask: AskDraft): void;
    attach(match: AskKey, ref: Text): void;
    amend(match: AskKey, ref: Text): void;
    withdraw(identity: AskIdentity): void;
    settle(match: AskKey, outcome: AskOutcome): void;
    unfinished(): readonly AskEntry[];
    prune(before: Instant): void;
}

interface Row {
    readonly [key: string]: unknown;
}

const isRow = (input: unknown): input is Row => typeof input === 'object' && input !== null;

const FAILURES: Record<Refusal['reason'], ParseFailure> = {
    empty: { kind: 'empty' },
    'too-long': { kind: 'out-of-range' },
    'bad-characters': { kind: 'not-a-string' },
    'bad-grammar': { kind: 'not-a-string' },
};

function lift<T>(result: Result<T, Refusal>): Result<T, ParseFailure> {
    return result.kind === 'ok' ? ok(result.value) : err(FAILURES[result.error.reason]);
}

export function parseRequester(input: unknown): Result<Requester, ParseFailure> {
    if (input === LOCAL_REQUESTER) {
        return ok(LOCAL_REQUESTER);
    }
    const text = parseText(input);
    return text.kind === 'ok' ? lift(toolName(text.value)) : text;
}

type AskNotes = Pick<AskEntry, 'ref' | 'outcome'>;

function notesOf(row: Row): Result<AskNotes, ParseFailure> {
    const ref = row.ref === null ? ok(null) : parseText(row.ref);
    if (ref.kind === 'err') return ref;
    const text = row.outcome === null ? ok(null) : parseText(row.outcome);
    if (text.kind === 'err') return text;
    const outcome = text.value === null ? null : outcomeOf(text.value);
    if (text.value !== null && outcome === null) return err({ kind: 'out-of-range' });
    return ok({ ref: ref.value, outcome });
}

export function parseAskEntry(input: unknown): Result<AskEntry, ParseFailure> {
    if (!isRow(input)) return err({ kind: 'not-a-row' });
    const exchangeText = parseText(input.exchange);
    const exchange = exchangeText.kind === 'ok' ? lift(exchangeName(exchangeText.value)) : exchangeText;
    if (exchange.kind === 'err') return exchange;
    const requester = parseRequester(input.requester);
    if (requester.kind === 'err') return requester;
    const idText = parseText(input.id);
    const id = idText.kind === 'ok' ? lift(requestId(idText.value, 'legacy-length')) : idText;
    if (id.kind === 'err') return id;
    const pane = parsePaneId(input.pane);
    if (pane.kind === 'err') return pane;
    const at = parseInstant(input.at);
    if (at.kind === 'err') return at;
    const notes = notesOf(input);
    if (notes.kind === 'err') return notes;
    return ok({ exchange: exchange.value, requester: requester.value, id: id.value, pane: pane.value, at: at.value, ...notes.value });
}
