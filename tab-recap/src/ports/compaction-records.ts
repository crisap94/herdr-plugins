import { err, ok } from '@stateforge-labs/session-ledger';
import type { Result } from '@stateforge-labs/session-ledger';
import { parseAgentKind, parseCompactionId, parsePaneId, parseTabId } from '#src/recap/domain/ids.ts';
import type { HarnessKind, CompactionId, SessionKey, ScopeId } from '#src/recap/domain/ids.ts';
import type { Origin } from '#src/recap/domain/origin.ts';
import type { Count } from '@stateforge-labs/session-ledger';
import type { Text } from '@stateforge-labs/session-ledger';
import type { Duration, Instant } from '@stateforge-labs/session-ledger';
import type { ParseFailure } from '@stateforge-labs/session-ledger';
import { parseCount } from '@stateforge-labs/session-ledger';
import { parseText } from '@stateforge-labs/session-ledger';
import { parseDuration, parseInstant } from '@stateforge-labs/session-ledger';

export type ActiveStage = 'briefing' | 'compacting' | 'restoring';
export type EndStage = 'compacted' | 'failed' | 'unconfirmed' | 'skipped';
export type Stage = ActiveStage | EndStage;

export type BriefOrigin = 'written' | 'template';

export type RetryMark = 'retried' | 'first-try';
export type QueueMark = 'queued' | 'direct';
export type CompactionActivity = 'auto-in-progress' | 'idle';

export interface CompactionRow {
    readonly id: CompactionId;
    readonly tab: ScopeId;
    readonly pane: SessionKey;
    readonly agent: HarnessKind;
    readonly stage: Stage;
    readonly brief: BriefOrigin | null;
    readonly writer: Text | null;
    readonly templateWhy: Text | null;
    readonly startedAt: Instant;
    readonly stageAt: Instant;
    readonly finishedAt: Instant | null;
    readonly tokensBefore: Count | null;
    readonly tokensAfter: Count | null;
    readonly took: Duration | null;
    readonly retry: RetryMark;
    readonly queue: QueueMark;
    readonly why: Text | null;
    readonly origin: Origin;
}

export interface CompactionStart {
    readonly tab: ScopeId;
    readonly pane: SessionKey;
    readonly agent: HarnessKind;
    readonly stage: Stage;
    readonly at: Instant;
    readonly writer?: Text | null;
    readonly why?: Text | null;
    readonly origin?: Origin;
    readonly answer?: Text | null;
}

export interface StageNote {
    readonly at: Instant;
    readonly brief?: BriefOrigin | null;
    readonly writer?: Text | null;
    readonly templateWhy?: Text | null;
    readonly queue?: QueueMark;
}

export interface CompactionFinish {
    readonly stage: EndStage;
    readonly at: Instant;
    readonly tokensBefore?: Count | null;
    readonly tokensAfter?: Count | null;
    readonly took?: Duration | null;
    readonly retry?: RetryMark;
    readonly why?: Text | null;
}

export interface CompactionShown {
    shownFor(tab: ScopeId): readonly CompactionRow[];
    answeredBy(answer: Text): CompactionRow | null;
    rowOf(id: CompactionId): CompactionRow | null;
    autoInProgress(): CompactionActivity;
}

export interface CompactionLog extends CompactionShown {
    begin(start: CompactionStart): CompactionId;
    advance(id: CompactionId, stage: ActiveStage, facts: StageNote): void;
    finish(id: CompactionId, end: CompactionFinish): void;
    dismissTurn(tab: ScopeId, pane: SessionKey, at: Instant): void;
    interrupted(at: Instant, why: Text): Count;
}

const STAGES: readonly Stage[] = ['briefing', 'compacting', 'restoring', 'compacted', 'failed', 'unconfirmed', 'skipped'];
const BRIEF_ORIGINS: readonly BriefOrigin[] = ['written', 'template'];
const ORIGINS: readonly Origin[] = ['operator', 'auto', 'request'];

interface Row {
    readonly [key: string]: unknown;
}

const isRow = (input: unknown): input is Row => typeof input === 'object' && input !== null;

type CompactionIdentity = Pick<CompactionRow, 'id' | 'tab' | 'pane' | 'agent' | 'stage' | 'brief'>;
type CompactionNotes = Pick<CompactionRow, 'writer' | 'templateWhy' | 'why'>;
type CompactionFlags = Pick<CompactionRow, 'retry' | 'queue' | 'origin'>;
type CompactionTimes = Pick<CompactionRow, 'startedAt' | 'stageAt' | 'finishedAt'>;
type CompactionMeasures = Pick<CompactionRow, 'tokensBefore' | 'tokensAfter' | 'took'>;

export function parseStage(input: unknown): Result<Stage, ParseFailure> {
    const found = STAGES.find((stage) => stage === input);
    return found === undefined ? err({ kind: 'out-of-range' }) : ok(found);
}

export function parseBriefOrigin(input: unknown): Result<BriefOrigin, ParseFailure> {
    const found = BRIEF_ORIGINS.find((origin) => origin === input);
    return found === undefined ? err({ kind: 'out-of-range' }) : ok(found);
}

function identityOf(row: Row): Result<CompactionIdentity, ParseFailure> {
    const id = parseCompactionId(row.id);
    if (id.kind === 'err') return id;
    const tab = parseTabId(row.tab);
    if (tab.kind === 'err') return tab;
    const pane = parsePaneId(row.pane);
    if (pane.kind === 'err') return pane;
    const agent = parseAgentKind(row.agent);
    if (agent.kind === 'err') return agent;
    const stage = parseStage(row.stage);
    if (stage.kind === 'err') return stage;
    const brief = row.brief === null ? ok(null) : parseBriefOrigin(row.brief);
    if (brief.kind === 'err') return brief;
    return ok({ id: id.value, tab: tab.value, pane: pane.value, agent: agent.value, stage: stage.value, brief: brief.value });
}

function notesOf(row: Row): Result<CompactionNotes, ParseFailure> {
    const writer = row.writer === null ? ok(null) : parseText(row.writer);
    if (writer.kind === 'err') return writer;
    const templateWhy = row.templateWhy === null ? ok(null) : parseText(row.templateWhy);
    if (templateWhy.kind === 'err') return templateWhy;
    const why = row.why === null ? ok(null) : parseText(row.why);
    if (why.kind === 'err') return why;
    return ok({ writer: writer.value, templateWhy: templateWhy.value, why: why.value });
}

function flagsOf(row: Row): Result<CompactionFlags, ParseFailure> {
    const origin = ORIGINS.find((value) => value === row.origin);
    if (origin === undefined) return err({ kind: 'out-of-range' });
    if (typeof row.retried !== 'boolean' || typeof row.queued !== 'boolean') return err({ kind: 'not-a-row' });
    return ok({ retry: row.retried ? 'retried' : 'first-try', queue: row.queued ? 'queued' : 'direct', origin });
}

function timesOf(row: Row): Result<CompactionTimes, ParseFailure> {
    const startedAt = parseInstant(row.startedAt);
    if (startedAt.kind === 'err') return startedAt;
    const stageAt = parseInstant(row.stageAt);
    if (stageAt.kind === 'err') return stageAt;
    const finishedAt = row.finishedAt === null ? ok(null) : parseInstant(row.finishedAt);
    if (finishedAt.kind === 'err') return finishedAt;
    return ok({ startedAt: startedAt.value, stageAt: stageAt.value, finishedAt: finishedAt.value });
}

function measuresOf(row: Row): Result<CompactionMeasures, ParseFailure> {
    const tokensBefore = row.tokensBefore === null ? ok(null) : parseCount(row.tokensBefore);
    if (tokensBefore.kind === 'err') return tokensBefore;
    const tokensAfter = row.tokensAfter === null ? ok(null) : parseCount(row.tokensAfter);
    if (tokensAfter.kind === 'err') return tokensAfter;
    const tookMs = row.tookMs === null ? ok(null) : parseDuration(row.tookMs);
    if (tookMs.kind === 'err') return tookMs;
    return ok({ tokensBefore: tokensBefore.value, tokensAfter: tokensAfter.value, took: tookMs.value });
}

export function parseCompactionRow(input: unknown): Result<CompactionRow, ParseFailure> {
    if (!isRow(input)) return err({ kind: 'not-a-row' });
    const identity = identityOf(input);
    if (identity.kind === 'err') return identity;
    const notes = notesOf(input);
    if (notes.kind === 'err') return notes;
    const flags = flagsOf(input);
    if (flags.kind === 'err') return flags;
    const times = timesOf(input);
    if (times.kind === 'err') return times;
    const measures = measuresOf(input);
    if (measures.kind === 'err') return measures;
    return ok({ ...identity.value, ...notes.value, ...flags.value, ...times.value, ...measures.value });
}
