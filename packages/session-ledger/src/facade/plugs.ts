import type * as sl from './contract-names.ts';
import { parseHarnessKind, parseScopeId, parseSessionKey, type RestoreText } from '#src/contract/ids.ts';
import { must } from '#src/protocol/result.ts';
import { brand } from '#src/recap/domain/brand.ts';
import { TranscriptRegistry, type HarnessKind } from '#src/ports/transcript-registry.ts';
import type { AsyncCheckedLedger } from '#src/ports/ledger.ts';
import type { AsyncCheckedRecapRecords, RecordedRun, FailedRun, Advance, Recap, LastRun } from '#src/ports/recap-records.ts';
import type { RecapRequest, Writer, Written } from '#src/ports/summarizer.ts';
import { UNREAD, type SessionReader, type Located, type ChunkResult, type PromptResult, type Position } from '#src/ports/transcripts.ts';
import type { Clock } from '#src/ports/clock.ts';
import type { Workplaces, RepoResult } from '#src/ports/lane-repo.ts';
import type { Unknown, Unknowable } from '#src/ports/unknowable.ts';
import type { Fact, FactId, Section } from '#src/recap/domain/fact.ts';
import type { Operation, Refusal } from '#src/recap/domain/ops.ts';
import type { LegacyFollowedSession, ScopeId } from '#src/recap/domain/followed-session-shape.ts';
import { parseText, textOf, type Text } from '#src/recap/domain/text.ts';
import { parseDuration, parseInstant, type Duration, type Instant } from '#src/recap/domain/time.ts';
import { parseFailureCause, type FailureCause } from '#src/recap/domain/failure-cause.ts';
import { FULL_WRITER_VIEW, keepNewestOf, nextHoursOf, prunedWriterView, type HiddenCounts, type PositiveCount, type WriterView } from '#src/recap/domain/writer-view.ts';
import type { Debounce } from '#src/recap/domain/debounce.ts';
import { PACING_TURN, type Pacing } from '#src/recap/domain/pacing.ts';
import type { EnginePlugs as LegacyPlugs, RestoreFacts as LegacyRestoreFacts } from '#src/recap/application/engine.ts';
import type { RecapWritten } from '#src/recap/application/ledger-reconcile.ts';
import type { KeepInput } from '#src/recap/application/recap-job.ts';
import { curate } from './curate.ts';
import { followedOf } from './translate.ts';

export interface RestoreHooks {
    readonly bytes: () => number | undefined;
    readonly render: (facts: LegacyRestoreFacts) => RestoreText | undefined;
}

export interface FacadePlugs extends Omit<LegacyPlugs, 'ran'> {
    on?(event: sl.LedgerEvent): void;
    restore?: RestoreHooks;
    curate?(scope: sl.ScopeId): Promise<void>;
    afterRun?(scope: sl.ScopeId, event: RecapWritten): Promise<void>;
}

const isLedgerFactId = (id: FactId): id is FactId & sl.FactId => id !== '';
const isPluginFactId = (id: sl.FactId): id is sl.FactId & FactId => id !== '';
const isLedgerText = (text: Text): text is Text & sl.Text => text.length >= 0;
const isLedgerCount = (count: PositiveCount): count is PositiveCount & sl.PositiveCount => Number.isSafeInteger(count) && count >= 1;

const bridged = <F, T extends F>(value: F, fits: (value: F) => value is T, what: string): T => {
    if (fits(value)) {
        return value;
    }
    throw new Error(`conformance subject: ${what} does not cross the boundary`);
};

const ledgerFactId = (id: FactId): sl.FactId => bridged(id, isLedgerFactId, 'a fact id');
const pluginFactId = (id: sl.FactId): FactId => bridged(id, isPluginFactId, 'a fact id');
const pluginFact = (fact: sl.Fact): Fact => ({ ...fact, id: pluginFactId(fact.id) });
const ledgerFact = (fact: Fact): sl.Fact => ({ ...fact, id: ledgerFactId(fact.id) });

const ledgerOperation = (op: Operation): sl.Operation => {
    if (op.op !== 'close' || op.anchor === undefined) {
        return op.op === 'close' ? { op: 'close', id: op.id, why: op.why } : op;
    }
    return { ...op, anchor: bridged(op.anchor, isLedgerText, 'an anchor') };
};

const ledgerRefusal = (refusal: Refusal): sl.Refusal => ({ op: ledgerOperation(refusal.op), reason: refusal.reason });

const ledgerRecorded = (run: RecordedRun): sl.RecordedRun => ({ ...run, changed: run.changed.map(ledgerFact), refused: run.refused.map(ledgerRefusal) });

const durationOf = (after: sl.Duration): Duration => must(parseDuration(after));
const causeOf = (detail: string): FailureCause => parseFailureCause(must(parseText(detail)));

const pluginUnknowable = (why: sl.Unknowable): Unknowable => {
    switch (why.why) {
        case 'timeout':
            return { why: 'timeout', after: durationOf(why.after) };
        case 'lease':
            return { why: 'lease', after: durationOf(why.after) };
        case 'unreadable':
            return { why: 'unreadable', detail: causeOf(why.detail) };
        case 'unreachable':
            return { why: 'unreachable', detail: causeOf(why.detail) };
        case 'failed':
            return { why: 'failed', code: why.code, detail: causeOf(why.detail) };
        case 'not-found':
            return { why: 'not-found', what: why.what };
        default: {
            const exhaustive: never = why;
            return exhaustive;
        }
    }
};
const pluginUnknown = (value: sl.Unknown): Unknown => ({ kind: 'unknown', why: pluginUnknowable(value.why) });

const isLedgerUnknown = (value: unknown): value is sl.Unknown => typeof value === 'object' && value !== null && 'kind' in value && value.kind === 'unknown';


const scopeOf = (scope: string): sl.ScopeId => must(parseScopeId(scope));
const keyOf = (key: string): sl.SessionKey => must(parseSessionKey(key));

const pluginRecords = (records: sl.Records): AsyncCheckedRecapRecords => ({
    readRecap: async (scope: ScopeId): Promise<Recap | null | Unknown> => {
        const found = await records.readRecap(scopeOf(scope));
        return isLedgerUnknown(found) ? pluginUnknown(found) : found;
    },
    lastRunOf: async (scope: ScopeId): Promise<LastRun | null | Unknown> => {
        const found = await records.lastRunOf(scopeOf(scope));
        return isLedgerUnknown(found) ? pluginUnknown(found) : found;
    },
    beginRun: (scope: ScopeId, backend: Text | null, at: Instant): Promise<void> =>
        records.beginRun(scopeOf(scope), backend, at),
    recordRun: (run: RecordedRun): Promise<void> =>
        records.recordRun(ledgerRecorded(run)),
    failRun: (run: FailedRun): Promise<void> =>
        records.failRun(run),
    advance: (move: Advance): Promise<void> =>
        records.advance(move),
});

const passedUnknown = <S, T>(value: S | sl.Unknown, convert: (each: S) => T): T | Unknown => (isLedgerUnknown(value) ? pluginUnknown(value) : convert(value));

const pluginLedger = (facts: sl.FactStore): AsyncCheckedLedger => ({
    openOf: async (task) => passedUnknown(await facts.openOf(task), (open) => open.map(pluginFact)),
    recentlyClosed: async (task, sinceMs) => passedUnknown(await facts.recentlyClosed(task, sinceMs), (closed) => closed.map(pluginFact)),
    allOf: async (task) => passedUnknown(await facts.allOf(task), (all) => all.map(pluginFact)),
    keysOf: async (tab) => { const found = await facts.keysOf(scopeOf(tab)); return isLedgerUnknown(found) ? pluginUnknown(found) : found.map((key) => must(parseText(key))); },
    historyOf: async (tab, pane) => await facts.historyOf(scopeOf(tab), keyOf(pane)),
});


const ledgerHidden = (hidden: HiddenCounts): sl.HiddenCounts =>
    new Map([...hidden].map(([section, count]): [Section, sl.PositiveCount] => [section, bridged(count, isLedgerCount, 'a hidden count')]));

const ledgerRequest = (request: RecapRequest): sl.RecapRequest => {
    const { retry, input, ...rest } = request;
    const ledgerInput: sl.RecapInput = {
        ...input,
        ledgers: input.ledgers.map((entry) => (entry.hidden === undefined ? { task: entry.task, facts: entry.facts } : { task: entry.task, facts: entry.facts, hidden: ledgerHidden(entry.hidden) })),
    };
    if (retry === undefined) {
        return { ...rest, input: ledgerInput };
    }
    const refused = retry.refused.map((each) => ({ ...each, operation: ledgerOperation(each.operation) }));
    return { ...rest, input: ledgerInput, retry: { ...retry, refused } };
};

const pluginWritten = (written: sl.Written): Written => (written.kind === 'written' ? written : pluginUnknown(written));

const pluginSummarizer = (writer: sl.Writer): Writer => ({
    backend: must(parseText(writer.backend)),
    contract: writer.contract,
    write: async (request: RecapRequest): Promise<Written> => pluginWritten(await writer.write(ledgerRequest(request))),
});

const pluginLocated = (located: sl.Located): Located => (located.kind === 'located' ? located : pluginUnknown(located));
const pluginChunk = (chunk: sl.Chunk | sl.Unknown): ChunkResult => (chunk.kind === 'chunk' ? chunk : pluginUnknown(chunk));

const ledgerPosition = (position: Position): sl.Position => ({
    cursor: brand<number, 'Cursor'>(position.cursor),
    tail: position.tail === null ? null : brand<string, 'Text'>(position.tail),
});

const transcriptsOf = (reader: sl.SessionReader): SessionReader => ({
    agent: brand<string, 'HarnessKind'>(reader.harness),
    inFlight: { kind: 'unsupported', why: 'in-flight-unavailable' },
    locate: async (session: LegacyFollowedSession): Promise<Located> => {
        const followed = followedOf(session);
        if (followed === null) {
            return { kind: 'unknown', why: { why: 'not-found', what: textOf(`a followed session for ${session.key}`) } };
        }
        return pluginLocated(await reader.locate(followed));
    },
    read: async (source, was, budget) => pluginChunk(await reader.read(brand<string, 'SourcePath'>(source), ledgerPosition(was), brand<number, 'Count'>(budget))),
    carry: (from, to, at) => (reader.carry === undefined || from.kind !== 'located' || to.kind !== 'located' ? Promise.resolve(UNREAD) : reader.carry({ kind: 'located', source: brand<string, 'SourcePath'>(from.source) }, { kind: 'located', source: brand<string, 'SourcePath'>(to.source) }, ledgerPosition(at))),
    latestPrompt: (): Promise<PromptResult> => Promise.resolve({ kind: 'prompt', text: null }),
});

class SessionRegistry extends TranscriptRegistry {
    private readonly sessions: sl.SessionSource;

    constructor(sessions: sl.SessionSource) {
        super(new Map(), null, (kind: HarnessKind): Text => {
            const harness = parseHarnessKind(kind);
            return harness.kind === 'ok' ? sessions.unavailableReason(harness.value) : textOf(`no reader for ${kind}`);
        });
        this.sessions = sessions;
    }

    override exact(kind: HarnessKind): SessionReader | undefined {
        const harness = parseHarnessKind(kind);
        const reader = harness.kind === 'ok' ? this.sessions.readerFor(harness.value) : undefined;
        return reader === undefined ? undefined : transcriptsOf(reader);
    }

    override readerFor(kind: HarnessKind): SessionReader | undefined {
        return this.exact(kind);
    }
}

const pluginClock = (clock: sl.Clock): Clock => ({ now: () => must(parseInstant(clock.now())) });

const pluginRepo = (result: sl.RepoResult): RepoResult => (result.kind === 'repo' || result.kind === 'no-repo' ? result : pluginUnknown(result));

const pluginRepos = (workplaces: sl.Workplaces): Workplaces => ({
    repoOf: async (cwd: string): Promise<RepoResult> => pluginRepo(await workplaces.repoOf(brand<string, 'Directory'>(cwd))),
});

const pluginWriterView = (view: sl.WriterView): WriterView =>
    view.kind === 'full' ? FULL_WRITER_VIEW : prunedWriterView(keepNewestOf(view.keepNewest), nextHoursOf(view.nextHours));

const pluginDebounce = (debounce: sl.Debounce): Debounce => (debounce.kind === 'off' ? debounce : { kind: 'window', window: durationOf(debounce.window) });

const pluginPacing = (pacing: sl.Pacing): Pacing => (pacing.kind === 'turn' ? PACING_TURN : { kind: 'smart', quiet: durationOf(pacing.quiet), maxWait: durationOf(pacing.maxWait) });

export const legacyPlugsOf = (plugs: sl.EnginePlugs): FacadePlugs => {
    const { settings } = plugs;
    const readers = new SessionRegistry(plugs.source.sessions);
    const curation = curate(plugs, { ledger: pluginLedger(plugs.store.facts), readers });
    return {
        source: { transcripts: readers },
        store: { records: pluginRecords(plugs.store.records), ledger: pluginLedger(plugs.store.facts) },
        models: { summarizer: () => pluginSummarizer(plugs.models.writer()) },
        environment: {
            clock: pluginClock(plugs.environment.clock),
            repos: pluginRepos(plugs.environment.workplaces),
            mint: (): FactId => brand<string, 'FactId'>(plugs.environment.ids.next()),
            log: (line: string) => {
                plugs.environment.log(brand<string, 'Text'>(line));
            },
        },
        settings: {
            language: () => settings.language(),
            writerView: () => pluginWriterView(settings.writerView()),
            ...(settings.keepInput === undefined ? {} : { keepInput: (): KeepInput => brand<boolean, 'KeepInput'>(settings.keepInput?.() === 'keep') }),
            ...(settings.pipeline === undefined ? {} : { pipeline: () => settings.pipeline?.() ?? 'one' }),
            ...(settings.debounce === undefined ? {} : { debounce: () => pluginDebounce(settings.debounce?.() ?? { kind: 'off' }) }),
            ...(settings.pacing === undefined ? {} : { pacing: () => pluginPacing(settings.pacing?.() ?? { kind: 'turn' }) }),
            ...(settings.visible === undefined ? {} : { visible: (id: ScopeId) => settings.visible?.(must(parseScopeId(String(id)))) ?? 'shown' }),
        },
        curate: curation.request,
        afterRun: curation.afterRun,
        restore: {
            bytes: () => settings.restoreBytes?.(),
            render: (facts: LegacyRestoreFacts) => settings.restoreText?.({
                at: facts.at,
                lastRun: facts.lastRun,
                open: facts.open.map(ledgerFact),
                closed: facts.closed.map(ledgerFact),
            }),
        },
        ...(plugs.on === undefined
            ? {}
            : {
                  on: (event: sl.LedgerEvent) => {
                      plugs.on?.(event);
                  },
              }),
    };
};

