import { appendFileSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { RecapJob, TranscriptRegistry, brand, causeOf, cursorOf, exitCodeOf, grewOf, instant, sourcePathOf, textOf, unknown } from '@stateforge-labs/session-ledger';
import type { ChunkResult, Clock, Instant, LegacySessionReader as SessionReader, LegacyWriter as Writer, Located, Position, PromptResult, RecapRequest, Text, Written } from '@stateforge-labs/session-ledger';
import { storeOver, type Store } from '#src/adapters/db/database.ts';
import { openDatabase } from '#src/adapters/db/open.ts';
import { MIGRATIONS } from '#src/adapters/db/schema/index.ts';
import { mintFactId } from '#src/adapters/db/ledger-rows.ts';
import { ClaudeTranscripts } from '#src/adapters/transcripts/claude/transcripts.ts';
import { FlooredRegistry } from '#src/adapters/transcripts/floored.ts';
import { checkedLedger, checkedRecords } from '#src/ports/guarded-reads.ts';
import type { SessionShare } from '#src/ports/session-history.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { laneFrom, seatOf } from '#src/recap/domain/lane.ts';
import { promptText } from '#src/adapters/job/prompts/recap-prompt.ts';
import { registryWith } from '#test/fakes/transcript-registry.ts';
import { scratchDir } from '#test/db/support.ts';
import { transcriptOf, type Turn } from '#test/e2e/support/replay-world.ts';
import { agentKind, tabId } from '#test/support/ids.ts';
import { seenLane } from '#test/support/seen.ts';
import { NO_REPOS } from '#test/support.ts';
import { DESKTOP_LANE, TERMINAL_LANE, type Lane } from './prompt-world.ts';

export { DESKTOP_LANE, TERMINAL_LANE, type Lane };
export const SESSION = 'f1005eba-1111-2222-3333-444455556666';
export const CODEX_SOURCE = '/home/u/.codex/sessions/rollout-f1005eba.jsonl';
export const FLOOR_AT = Date.parse('2026-11-25T10:00:00Z');

export interface Read {
    readonly source: string;
    readonly cursor: number;
    readonly tail: string | null;
}

export interface Span {
    readonly from: number;
    readonly to: number;
}

export interface Call {
    readonly tab: string;
    readonly prompt: string;
}

export interface Gate {
    readonly arrived: () => number;
    open(): void;
}

export interface FloorWorld {
    readonly dir: string;
    readonly path: string;
    readonly source: string;
    readonly store: Store;
    readonly settings: { sessionShare: SessionShare };
    readonly clock: { at: number };
    readonly reads: Read[];
    readonly spans: Span[];
    readonly calls: Call[];
    readonly registry: FlooredRegistry;
    readonly inner: TranscriptRegistry;
    readonly job: RecapJob;
    append(turns: readonly Turn[]): void;
    size(): number;
    turn(lane: Lane, extra?: readonly Lane[], session?: string): Promise<void>;
    sourceOf(session: string): string;
    appendTo(session: string, turns: readonly Turn[]): void;
    request(lane: Lane): Promise<void>;
    failNext(): void;
    gateReads(): Gate;
    gateNextLocate(): Gate;
    gateWriter(): Gate;
    codexTurn(text: string): void;
    done(): void;
}

export interface FloorOptions {
    readonly share?: SessionShare;
    readonly seam?: boolean;
    readonly name?: string;
}

export const turnsOf = (prefix: string, n: number): readonly Turn[] => Array.from({ length: n }, (_, i) => ({ prompt: `${prefix} ask ${String(i + 1).padStart(3, '0')}`, said: [`${prefix} answer ${String(i + 1).padStart(3, '0')}`] }));

function gateOf(): Gate & { readonly wait: () => Promise<void> } {
    let arrived = 0;
    const held: { release: (() => void) | null } = { release: null };
    const opened = new Promise<void>((resolve) => { held.release = resolve; });
    return { arrived: () => arrived, open: () => { held.release?.(); }, wait: () => { arrived += 1; return opened; } };
}

interface Gates {
    reads: ReturnType<typeof gateOf> | null;
    writer: ReturnType<typeof gateOf> | null;
    locate: ReturnType<typeof gateOf> | null;
}

function spyOf(real: SessionReader, reads: Read[], spans: Span[], gates: Gates): SessionReader {
    return {
        agent: real.agent,
        inFlight: real.inFlight,
        locate: async (session) => {
            const held = gates.locate;
            gates.locate = null;
            if (held !== null) await held.wait();
            return real.locate(session);
        },
        latestPrompt: (source, budget) => real.latestPrompt(source, budget),
        read: async (source, was, budget) => {
            reads.push({ source, cursor: was.cursor, tail: was.tail });
            if (gates.reads !== null) await gates.reads.wait();
            const chunk = await real.read(source, was, budget);
            if (chunk.kind === 'chunk' && chunk.entries.length > 0) spans.push({ from: was.cursor, to: chunk.position.cursor });
            return chunk;
        },
    };
}

function codexOf(pending: string[]): SessionReader {
    let at = 0;
    return {
        agent: agentKind('codex'),
        inFlight: { kind: 'unsupported', why: 'unregistered-reader' },
        locate: (): Promise<Located> => Promise.resolve({ kind: 'located', source: sourcePathOf(CODEX_SOURCE) }),
        latestPrompt: (): Promise<PromptResult> => Promise.resolve({ kind: 'prompt', text: null }),
        read: (_source: string, was: Position): Promise<ChunkResult> => {
            const entries = pending.splice(0).map((text) => ({ role: 'user' as const, text: textOf(text) }));
            at += entries.length;
            return Promise.resolve({ kind: 'chunk', entries, title: null, lastPrompt: null, harnessRecap: null, notes: [], position: { cursor: cursorOf(Math.max(was.cursor, at)), tail: null }, grew: grewOf(entries.length > 0) });
        },
    };
}

export const seatOfLane = (lane: Lane, agent: string = 'claude', session: string = SESSION): ReturnType<typeof seatOf> => seatOf(laneFrom(seenLane({ paneId: lane.pane, tabId: lane.tab, workspaceId: lane.workspace, agent, session })));

export function floorWorld(options: FloorOptions = {}): FloorWorld {
    const dir = scratchDir(options.name ?? 'floor');
    const path = join(dir, 'tab-recap.db');
    const opened = openDatabase(fsPathOf(path), MIGRATIONS);
    if (opened.kind !== 'ready') throw new Error(`the floor store is ${opened.kind}`);
    const settings = { sessionShare: options.share ?? 'on' };
    const clock = { at: FLOOR_AT };
    const store = storeOver(opened.db, options.seam === false ? {} : { share: (): SessionShare => settings.sessionShare });
    const source = join(dir, 'projects', '-floor', `${SESSION}.jsonl`);
    mkdirSync(dirname(source), { recursive: true });
    writeFileSync(source, '');
    const reads: Read[] = [];
    const spans: Span[] = [];
    const calls: Call[] = [];
    const gates: Gates = { reads: null, writer: null, locate: null };
    const codexPending: string[] = [];
    const failing = { next: false };
    const begun: string[] = [];
    const inner = registryWith({ claude: spyOf(new ClaudeTranscripts(fsPathOf(join(dir, 'projects'))), reads, spans, gates), codex: codexOf(codexPending) });
    const time: Clock = { now: (): Instant => instant(clock.at) };
    const registry = new FlooredRegistry(inner, store.floors, () => settings, time);
    const records = checkedRecords(store.records);
    const writer: Writer = {
        backend: textOf('fake'),
        contract: 'strict',
        write: async (request: RecapRequest): Promise<Written> => {
            calls.push({ tab: begun.at(-1) ?? '', prompt: promptText(request) });
            if (gates.writer !== null) await gates.writer.wait();
            if (failing.next) {
                failing.next = false;
                return unknown({ why: 'failed', code: exitCodeOf(1), detail: causeOf(textOf('the model exited')) });
            }
            return { kind: 'written', text: textOf(JSON.stringify({ ops: [] })), costUsd: brand<number, 'Usd'>(0) };
        },
    };
    const job = new RecapJob({
        writerView: (): { readonly kind: 'full' } => ({ kind: 'full' }), mint: mintFactId, repos: NO_REPOS, transcripts: options.seam === false ? inner : registry,
        records: { ...records, beginRun: (tab, backend, at): void => { begun.push(tab); records.beginRun(tab, backend, at); } },
        ledger: checkedLedger(store.ledger), clock: time, summarizer: (): Writer => writer,
        language: (): Text => brand<string, 'Text'>('en'), log: (): void => undefined,
    });
    const sourceFor = (session: string): string => join(dir, 'projects', '-floor', `${session}.jsonl`);
    const send = (lane: Lane, extra: readonly Lane[], cause: 'turn-ended' | 'requested', session: string = SESSION): Promise<void> => {
        const seats = [seatOfLane(lane, 'claude', session), ...extra.map((other) => seatOfLane(other, 'codex', 'codex-1'))];
        job.request(tabId(lane.tab), seats, cause);
        return job.flush(tabId(lane.tab));
    };
    return {
        dir, path, source, store, settings, clock, reads, spans, calls, registry, inner, job,
        append: (turns) => { appendFileSync(source, transcriptOf(turns)); },
        size: () => statSync(source).size,
        turn: (lane, extra = [], session = SESSION) => send(lane, extra, 'turn-ended', session),
        sourceOf: sourceFor,
        appendTo: (session, turns) => { appendFileSync(sourceFor(session), transcriptOf(turns)); },
        request: (lane) => send(lane, [], 'requested'),
        failNext: () => { failing.next = true; },
        gateReads: () => { const gate = gateOf(); gates.reads = gate; return gate; },
        gateWriter: () => { const gate = gateOf(); gates.writer = gate; return gate; },
        gateNextLocate: () => { const gate = gateOf(); gates.locate = gate; return gate; },
        codexTurn: (text) => { codexPending.push(text); },
        done: () => { store.close(); rmSync(dir, { recursive: true, force: true }); },
    };
}

export function runReads(store: Store, tab: string): readonly { readonly pane: string; readonly from: number; readonly to: number }[] {
    return store.db.prepare('SELECT t.pane AS pane, r.from_cursor AS "from", r.to_cursor AS "to" FROM run_read r JOIN transcript t ON t.id = r.transcript_id JOIN run ON run.id = r.run_id WHERE t.tab_id = ? ORDER BY run.at, r.from_cursor').all(tab).map((row) => ({ pane: String(row.pane), from: Number(row.from), to: Number(row.to) }));
}

export function cursorOfTab(store: Store, tab: string, source: string): number | null {
    const row = store.db.prepare('SELECT cursor FROM transcript WHERE tab_id = ? AND source = ? ORDER BY cursor DESC LIMIT 1').get(tab, source);
    return row === null ? null : Number(row.cursor);
}

export function writerRuns(store: Store, tab: string): number {
    const row = store.db.prepare("SELECT count(*) AS n FROM run JOIN chapter ON chapter.id = run.chapter_id WHERE chapter.tab_id = ? AND run.backend = 'fake'").get(tab);
    return row === null ? 0 : Number(row.n);
}

export const withTail = (cursor: number, tail: string | null): { readonly cursor: number; readonly tail: string | null } => ({ cursor, tail });

export const nowAt = (world: FloorWorld, at: number): Instant => { world.clock.at = at; return instant(at); };
