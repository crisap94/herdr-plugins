import { appendFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { FULL_WRITER_VIEW, brand, causeOf, cursorOf, exitCodeOf, grewOf, instant, sourcePathOf, textOf, unknown } from '@stateforge-labs/session-ledger';
import type { ChunkResult, Clock, Engine, Instant, LegacySessionReader as SessionReader, Located, Position, PromptResult, LegacyKeepInput as KeepInput, LegacyWriter as Writer, Pacing, RecapRequest, Shown, Text, TranscriptRegistry, Written } from '@stateforge-labs/session-ledger';
import type { Store } from '#src/adapters/db/database.ts';
import { mintFactId } from '#src/adapters/db/ledger-rows.ts';
import { promptText } from '#src/adapters/job/prompts/recap-prompt.ts';
import { ClaudeTranscripts } from '#src/adapters/transcripts/claude/transcripts.ts';
import { FlooredRegistry } from '#src/adapters/transcripts/floored.ts';
import { pluginEngine } from '#src/engine/engine-adapter.ts';
import { tabRecaps, type TabRecaps } from '#src/engine/tab-recaps.ts';
import { scopedRecaps } from '#src/engine/scoped-recaps.ts';
import { DisplayedWriter } from '#src/adapters/job/scope-display.ts';
import { checkedLedger, checkedRecords } from '#src/ports/guarded-reads.ts';
import type { SessionShare } from '#src/ports/session-history.ts';
import type { ScopeId } from '#src/recap/domain/ids.ts';
import { laneFrom, type FollowedSession } from '#src/recap/domain/lane.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { scratchDir } from '#test/db/support.ts';
import { transcriptOf, type Turn } from '#test/e2e/support/replay-world.ts';
import { registryWith } from '#test/fakes/transcript-registry.ts';
import { agentKind, tabId } from '#test/support/ids.ts';
import { seenLane } from '#test/support/seen.ts';
import { NO_REPOS } from '#test/support.ts';
import { DESKTOP_LANE, TERMINAL_LANE, storeAt, type Lane } from './prompt-world.ts';

export { DESKTOP_LANE, TERMINAL_LANE, type Lane };
export const SESSION_X = 'a1005eba-1111-2222-3333-444455556666';
export const SESSION_Y = 'b2005eba-1111-2222-3333-444455556666';
export const SCOPE_START = Date.parse('2026-11-25T10:00:00Z');

export interface ScopeCall {
    readonly scope: string;
    readonly prompt: string;
    readonly request: RecapRequest;
}

export interface WirePlugs {
    readonly store: Store;
    readonly transcripts: TranscriptRegistry;
    readonly writer: Writer;
    readonly clock: Clock;
    readonly log: (line: string) => void;
}

export interface ScopeParts {
    readonly wire?: (plugs: WirePlugs) => { readonly engine: Engine; readonly recaps: TabRecaps };
    readonly recaps?: (engine: Engine, store: Store) => TabRecaps;
    readonly writer?: (inner: Writer, store: Store) => Writer;
    readonly visible?: (store: Store) => (scope: ScopeId) => Shown;
    readonly pacing?: Pacing;
    readonly name?: string;
}

export interface ScopeWorld {
    readonly dir: string;
    readonly path: string;
    readonly store: Store;
    readonly engine: Engine;
    readonly recaps: TabRecaps;
    readonly calls: ScopeCall[];
    readonly asked: string[];
    readonly logs: string[];
    readonly clock: { at: number };
    lane(view: Lane, session?: string | null, status?: string, agent?: string): FollowedSession;
    say(session: string, turns: readonly Turn[]): void;
    codexSays(text: string): void;
    turn(view: Lane, lanes: readonly FollowedSession[]): Promise<void>;
    failNext(): void;
    done(): void;
}

export const askOf = (prefix: string, n: number): readonly Turn[] => Array.from({ length: n }, (_, i) => ({ prompt: `${prefix} item ${String(i + 1).padStart(3, '0')}`, said: [`${prefix} answer ${String(i + 1).padStart(3, '0')}`] }));

const userTexts = (prompt: string): readonly string[] => [...prompt.matchAll(/<turn role="user"[^>]*>([^<]+)<\/turn>/g)].flatMap((found) => (found[1] === undefined ? [] : [found[1]]));

const sectionAt = (n: number): string => ['needs', 'now', 'next', 'decisions'][n % 4] ?? 'now';

const WORDS = 'amber basil cedar delta ember fable garnet harbor indigo juniper kestrel lantern meadow nectar orchid pepper quartz raven saffron timber umber velvet willow xenon yarrow zephyr anchor beacon canyon dune estuary fjord glacier hollow island jetty knoll lagoon mesa notch'.split(' ');

const hashOf = (text: string): number => Array.from({ length: text.length }, (_, at) => text.charCodeAt(at)).reduce((sum, code) => (sum * 31 + code) % 104_729, 7);

const wordsOf = (said: string): string => {
    const at = hashOf(said);
    return [0, 1, 2].map((step) => WORDS[(at + step * 13) % WORDS.length] ?? 'plain').join(' ');
};

export function answerOf(prompt: string): string {
    const ops = userTexts(prompt).map((said, n) => Object.assign({ op: 'add', section: sectionAt(n), text: `Wired the ${wordsOf(said)} reader`, anchor: said }, sectionAt(n) === 'decisions' ? { why: 'it keeps one ledger' } : {}));
    return JSON.stringify({ ops });
}

function codexOf(pending: string[]): SessionReader {
    let at = 0;
    return {
        agent: agentKind('codex'),
        inFlight: { kind: 'unsupported', why: 'unregistered-reader' },
        locate: (): Promise<Located> => Promise.resolve({ kind: 'located', source: sourcePathOf('/home/u/.codex/sessions/rollout-scope.jsonl') }),
        latestPrompt: (): Promise<PromptResult> => Promise.resolve({ kind: 'prompt', text: null }),
        read: (_source: string, was: Position): Promise<ChunkResult> => {
            const entries = pending.splice(0).map((text) => ({ role: 'user' as const, text: textOf(text) }));
            at += entries.length;
            return Promise.resolve({ kind: 'chunk', entries, title: null, lastPrompt: null, harnessRecap: null, notes: [], position: { cursor: cursorOf(Math.max(was.cursor, at)), tail: null }, grew: grewOf(entries.length > 0) });
        },
    };
}

function recordingWriter(calls: ScopeCall[], failing: { next: boolean }): Writer {
    return {
        backend: textOf('fake'),
        contract: 'strict',
        write: (request: RecapRequest): Promise<Written> => {
            const prompt = promptText(request);
            calls.push({ scope: String(request.input.scope.id), prompt, request });
            if (failing.next) {
                failing.next = false;
                return Promise.resolve(unknown({ why: 'failed', code: exitCodeOf(1), detail: causeOf(textOf('the model exited')) }));
            }
            return Promise.resolve({ kind: 'written', text: textOf(answerOf(prompt)), costUsd: brand<number, 'Usd'>(0) });
        },
    };
}

function plainEngine(parts: ScopeParts, plugs: WirePlugs): Engine {
    const settings = { sessionShare: 'on' as SessionShare };
    const visible = parts.visible?.(plugs.store);
    return pluginEngine({
        source: { transcripts: new FlooredRegistry(plugs.transcripts, plugs.store.floors, () => settings, plugs.clock) },
        store: { records: checkedRecords(plugs.store.records), ledger: checkedLedger(plugs.store.ledger) },
        models: { summarizer: (): Writer => plugs.writer, enumerator: () => null },
        environment: { clock: plugs.clock, repos: NO_REPOS, mint: mintFactId, log: plugs.log },
        settings: {
            language: (): Text => brand<string, 'Text'>('en'), writerView: () => FULL_WRITER_VIEW, keepInput: (): KeepInput => brand<boolean, 'KeepInput'>(true),
            ...(parts.pacing === undefined ? {} : { pacing: (): Pacing => parts.pacing ?? { kind: 'turn' } }),
            ...(visible === undefined ? {} : { visible }),
        },
    });
}

export function scopeWorld(parts: ScopeParts = {}): ScopeWorld {
    const dir = scratchDir(parts.name ?? 'scope');
    const path = join(dir, 'tab-recap.db');
    const store = storeAt(path);
    const clock = { at: SCOPE_START };
    const calls: ScopeCall[] = [];
    const failing = { next: false };
    const codexPending: string[] = [];
    const projects = join(dir, 'projects');
    const sourceOf = (session: string): string => join(projects, '-scope', `${session}.jsonl`);
    const time = { now: (): Instant => instant(clock.at) };
    const inner = recordingWriter(calls, failing);
    const wrapped = parts.writer === undefined ? inner : parts.writer(inner, store);
    const asked: string[] = [];
    const logs: string[] = [];
    const writer: Writer = { backend: wrapped.backend, contract: wrapped.contract, write: (request) => { asked.push(String(request.input.scope.id)); return wrapped.write(request); } };
    const transcripts = registryWith({ claude: new ClaudeTranscripts(fsPathOf(projects)), codex: codexOf(codexPending) });
    const plugs: WirePlugs = { store, transcripts, writer, clock: time, log: (line): void => { logs.push(line); } };
    const wired = parts.wire?.(plugs);
    const engine = wired?.engine ?? plainEngine(parts, plugs);
    const recaps = wired?.recaps ?? (parts.recaps === undefined ? tabRecaps(engine) : parts.recaps(engine, store));
    const say = (session: string, turns: readonly Turn[]): void => {
        const file = sourceOf(session);
        mkdirSync(dirname(file), { recursive: true });
        appendFileSync(file, transcriptOf(turns));
    };
    return {
        dir, path, store, engine, recaps, calls, asked, logs, clock,
        lane: (view, session = SESSION_X, status = 'idle', agent = 'claude') => {
            if (session !== null) {
                mkdirSync(dirname(sourceOf(session)), { recursive: true });
                appendFileSync(sourceOf(session), '');
            }
            return laneFrom(seenLane({ paneId: view.pane, tabId: view.tab, workspaceId: view.workspace, agent, session: session ?? '', status }));
        },
        say,
        codexSays: (text) => { codexPending.push(text); },
        turn: async (view, lanes) => {
            clock.at += 60_000;
            recaps.turnEnded(tabId(view.tab), lanes, 'turn-ended');
            await engine.flushAll();
        },
        failNext: () => { failing.next = true; },
        done: () => { store.close(); rmSync(dir, { recursive: true, force: true }); },
    };
}

export function emptyTranscript(world: ScopeWorld, session: string): void {
    writeFileSync(join(world.dir, 'projects', '-scope', `${session}.jsonl`), '');
}

export async function turnScript(world: ScopeWorld): Promise<void> {
    const terminal = world.lane(TERMINAL_LANE);
    const desktop = world.lane(DESKTOP_LANE);
    world.recaps.sync(tabId(TERMINAL_LANE.tab), [terminal]);
    world.recaps.sync(tabId(DESKTOP_LANE.tab), [desktop]);
    for (const n of [1, 2, 3]) {
        world.say(SESSION_X, askOf(`turn ${n}`, 2));
        await world.turn(n % 2 === 1 ? TERMINAL_LANE : DESKTOP_LANE, [n % 2 === 1 ? terminal : desktop]);
    }
}

export const SCOPE_X = `ss:claude:${SESSION_X}`;
export const SCOPE_Y = `ss:claude:${SESSION_Y}`;

export function scopesOn(extra: ScopeParts = {}): ScopeParts {
    return {
        ...extra,
        recaps: (engine, store) => { store.scopes.enable(); return scopedRecaps(engine, store.scopes); },
        writer: (inner, store) => new DisplayedWriter(inner, store.scopes),
    };
}

export function scopeRuns(world: ScopeWorld, scope: string): number {
    const row = world.store.db.prepare("SELECT count(*) AS n FROM run JOIN chapter ON chapter.id = run.chapter_id WHERE chapter.tab_id = ? AND run.backend = 'fake'").get(scope);
    return row === null ? 0 : Number(row['n']);
}
