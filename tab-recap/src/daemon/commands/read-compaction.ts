import { exchangeName, requestId, type ExchangeName, type RequestId } from '@stateforge-labs/herdr-sdk/pane-tokens';
import { must, ok, parseInstant, textOf, type Instant, type Text } from '@stateforge-labs/session-ledger';
import { COMPACT_FAILURES } from '#src/protocol/exchanges/compact.ts';
import { LOCAL_REQUESTER, type AskBook } from '#src/ports/ask-ledger.ts';
import type { CompactionRow } from '#src/ports/compaction-records.ts';
import type { CompactionView, DaemonApiPort } from '#src/ports/daemon-commands.ts';
import type { AskOutcome } from '#src/recap/domain/ask-outcome.ts';
import { NO, YES, type Flag } from '#src/recap/domain/gui-tab-parts.ts';
import { parseCompactionId, parsePaneId, parseTabId, type ScopeId, type SessionKey } from '#src/recap/domain/ids.ts';
import type { CompactionOrigin, CompactionStage } from '#src/wire/api/index.ts';
import type { Wired } from '../wired.ts';
import type { CommandMaker } from './deps.ts';
import { tabKnown } from './refresh.ts';

export const API_EXCHANGE: ExchangeName = must(exchangeName('api'));

export type WorkKind = 'compaction' | 'handoff';

export interface HandoffResult {
    readonly kind: Text;
    readonly reason: Text | null;
    readonly at: Instant;
}

export interface WorkNote {
    readonly kind: WorkKind;
    readonly tab: ScopeId;
    readonly pane: SessionKey;
    readonly to: SessionKey | null;
    readonly origin: CompactionOrigin | null;
    readonly isJoined: Flag;
    readonly row: Text | null;
    readonly result: HandoffResult | null;
    readonly at: Instant;
}

export interface Work {
    readonly note: WorkNote;
    readonly outcome: AskOutcome | null;
}

interface Row {
    readonly [key: string]: unknown;
}

const isRow = (input: unknown): input is Row => typeof input === 'object' && input !== null;

const ORIGINS: readonly CompactionOrigin[] = ['operator', 'auto', 'request'];

export const scopeKnown = (wired: Wired, scope: ScopeId): Flag => (tabKnown(wired, scope) === YES || wired.store.scopes.viewsOf(scope).length > 0 ? YES : NO);

export function askIdOf(id: Text): RequestId | null {
    const hex = id.replaceAll('-', '');
    if (!/^[0-9a-f]{32}$/u.test(hex)) { return null; }
    const made = requestId(hex.slice(-16), 'legacy-length');
    return made.kind === 'ok' ? made.value : null;
}

interface Places {
    readonly tab: ScopeId;
    readonly pane: SessionKey;
    readonly to: SessionKey | null;
}

function placesOf(raw: Row): Places | null {
    const tab = parseTabId(raw['tab']);
    const pane = parsePaneId(raw['pane']);
    const to = raw['to'] === null ? ok(null) : parsePaneId(raw['to']);
    return tab.kind === 'ok' && pane.kind === 'ok' && to.kind === 'ok' ? { tab: tab.value, pane: pane.value, to: to.value } : null;
}

function resultOf(raw: Row): HandoffResult | null {
    const at = parseInstant(raw['at']);
    if (typeof raw['kind'] !== 'string' || at.kind !== 'ok') { return null; }
    return { kind: textOf(raw['kind']), reason: typeof raw['reason'] === 'string' ? textOf(raw['reason']) : null, at: at.value };
}

interface StoredNote extends WorkNote {
    readonly id: Text;
}

type Extras = Pick<WorkNote, 'origin' | 'isJoined' | 'row' | 'result'>;

function extrasOf(raw: Row): Extras {
    return {
        origin: ORIGINS.find((each) => each === raw['origin']) ?? null,
        isJoined: raw['isJoined'] === YES ? YES : NO,
        row: typeof raw['row'] === 'string' ? textOf(raw['row']) : null,
        result: isRow(raw['result']) ? resultOf(raw['result']) : null,
    };
}

function noteOf(raw: Row): StoredNote | null {
    const places = placesOf(raw);
    const at = parseInstant(raw['at']);
    const kind = raw['kind'] === 'compaction' || raw['kind'] === 'handoff' ? raw['kind'] : null;
    if (places === null || at.kind !== 'ok' || kind === null || typeof raw['id'] !== 'string') { return null; }
    return { kind, ...places, ...extrasOf(raw), id: textOf(raw['id']), at: at.value };
}

export function parseWorkNote(ref: Text): StoredNote | null {
    try {
        const raw: unknown = JSON.parse(ref);
        return isRow(raw) ? noteOf(raw) : null;
    } catch {
        return null;
    }
}

export function recordWork(asks: Pick<AskBook, 'record'>, id: Text, note: WorkNote): void {
    const key = askIdOf(id);
    if (key === null) { return; }
    asks.record({ exchange: API_EXCHANGE, requester: LOCAL_REQUESTER, id: key, pane: note.pane, at: note.at, ref: textOf(JSON.stringify({ ...note, id })) });
}

export function amendWork(asks: Pick<AskBook, 'amend'>, id: Text, note: WorkNote): void {
    const key = askIdOf(id);
    if (key !== null) { asks.amend({ exchange: API_EXCHANGE, id: key, pane: note.pane }, textOf(JSON.stringify({ ...note, id }))); }
}

export function workOf(asks: Pick<AskBook, 'lookup'>, id: Text, kind: WorkKind): Work | null {
    const key = askIdOf(id);
    const entry = key === null ? null : asks.lookup(API_EXCHANGE, LOCAL_REQUESTER, key);
    const note = entry === null || entry.ref === null ? null : parseWorkNote(entry.ref);
    return entry === null || note === null || note.kind !== kind || note.id !== id ? null : { note, outcome: entry.outcome };
}

export function settleWork(asks: Pick<AskBook, 'settle'>, id: Text, note: WorkNote, outcome: AskOutcome): void {
    const key = askIdOf(id);
    if (key !== null) { asks.settle({ exchange: API_EXCHANGE, id: key, pane: note.pane }, outcome); }
}

export function outcomeOfRow(row: CompactionRow | null): AskOutcome {
    if (row === null) { return { kind: 'failed', reason: COMPACT_FAILURES.noTarget }; }
    if (row.stage === 'compacted') { return { kind: 'done' }; }
    if (row.stage === 'skipped') { return { kind: 'failed', reason: COMPACT_FAILURES.skipped }; }
    return row.stage === 'unconfirmed' ? { kind: 'settled' } : { kind: 'failed', reason: COMPACT_FAILURES.error };
}

const ANSWER_PREFIX = 'api:';
const ANSWER_TAIL = 12;

export function rowAnswerOf(id: Text): Text | null {
    const hex = id.replaceAll('-', '');
    return /^[0-9a-f]{32}$/u.test(hex) ? textOf(`${ANSWER_PREFIX}${hex.slice(-ANSWER_TAIL)}`) : null;
}

export function rowFor(wired: Wired, id: Text, note: WorkNote): CompactionRow | null {
    const { compactions } = wired.store;
    const answer = rowAnswerOf(id);
    const own = answer === null ? null : compactions.answeredBy(answer);
    if (own !== null || note.isJoined === NO) { return own; }
    if (note.row !== null) {
        const shared = parseCompactionId(note.row);
        return shared.kind === 'ok' ? compactions.rowOf(shared.value) : null;
    }
    return compactions.shownFor(note.tab).find((row) => row.pane === note.pane && row.startedAt >= note.at) ?? null;
}

const STAGE_TEXT: Readonly<Record<CompactionStage, Text>> = {
    queued: textOf('compaction queued'),
    joined: textOf('joined the compaction running on this lane'),
    briefing: textOf('writing what the lane keeps'),
    compacting: textOf('compacting'),
    restoring: textOf('telling the lane where things stand'),
    compacted: textOf('compacted'),
    failed: textOf('not compacted'),
    unconfirmed: textOf('not confirmed: check the lane'),
    skipped: textOf('not compacted: skipped'),
    interrupted: textOf('the daemon restarted during the compaction'),
};

interface Reading {
    readonly stage: CompactionStage;
    readonly reason: Text | null;
    readonly at: Instant;
}

function settledReading(outcome: AskOutcome, note: WorkNote): Reading {
    if (outcome.kind === 'done') { return { stage: 'compacted', reason: null, at: note.at }; }
    if (outcome.kind === 'interrupted') { return { stage: 'interrupted', reason: null, at: note.at }; }
    if (outcome.kind === 'settled') { return { stage: 'unconfirmed', reason: null, at: note.at }; }
    const reason = outcome.kind === 'failed' ? textOf(outcome.reason) : null;
    return { stage: outcome.kind === 'failed' && outcome.reason === COMPACT_FAILURES.skipped ? 'skipped' : 'failed', reason, at: note.at };
}

function runningReading(row: CompactionRow | null, note: WorkNote): Reading {
    if (row === null) { return { stage: note.isJoined === YES ? 'joined' : 'queued', reason: null, at: note.at }; }
    return { stage: row.stage, reason: row.why, at: row.finishedAt ?? row.stageAt };
}

function unsettledReading(wired: Wired, id: Text, note: WorkNote, began: Instant): Reading {
    const row = rowFor(wired, id, note);
    if (note.isJoined === YES && row !== null && row.finishedAt !== null) {
        const outcome = outcomeOfRow(row);
        settleWork(wired.store.asks, id, note, outcome);
        return settledReading(outcome, note);
    }
    if (note.at < began) { return { stage: 'interrupted', reason: null, at: note.at }; }
    return runningReading(row, note);
}

export function compactionViewOf(wired: Wired, id: Text, work: Work, began: Instant): CompactionView | null {
    const parsed = parseCompactionId(id);
    if (parsed.kind !== 'ok') { return null; }
    const { note, outcome } = work;
    const reading = outcome === null ? unsettledReading(wired, id, note, began) : settledReading(outcome, note);
    return { id: parsed.value, tab: note.tab, pane: note.pane, origin: note.origin ?? 'operator', stage: reading.stage, reason: reading.reason, createdAt: note.at, updatedAt: reading.at, text: STAGE_TEXT[reading.stage] };
}

type Read = ReturnType<DaemonApiPort['compaction']>;

export const makeCompaction: CommandMaker<'compaction'> = (deps) => (id): Read => {
    const work = workOf(deps.wired().store.asks, textOf(id), 'compaction');
    const view = work === null ? null : compactionViewOf(deps.wired(), textOf(id), work, deps.daemon.deps.startedAt);
    return Promise.resolve(view === null ? { kind: 'refused', reason: 'unknown-compaction', detail: null } : { kind: 'ok', value: view });
};
