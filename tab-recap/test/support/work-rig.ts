import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { instant, must, parseDirectory, parseNonEmptyText, textOf, usdOf, type Directory, type Instant, type NonEmptyText, type Text } from '@stateforge-labs/session-ledger';
import type { CompactTarget } from '@stateforge-labs/session-ledger';
import { DaemonBus } from '#src/adapters/api/bus.ts';
import type { Store } from '#src/adapters/db/database.ts';
import { handoffBytesOf } from '#src/adapters/db/handoff-ids.ts';
import { messagesFor } from '#src/i18n/index.ts';
import { LOCAL_REQUESTER } from '#src/ports/ask-ledger.ts';
import type { ActiveStage, EndStage } from '#src/ports/compaction-records.ts';
import type { CompactAsk, HandoffAskRecord } from '#src/ports/requests.ts';
import { emptyBoard, type Board } from '#src/recap/domain/board.ts';
import { requestId } from '@stateforge-labs/herdr-sdk/pane-tokens';
import { HANDOFF_EXCHANGE } from '#src/recap/domain/handoff.ts';
import type { StoredHandoffOutcome } from '#src/recap/domain/handoff-outcome.ts';
import type { CompactionId, HandoffId, SessionKey } from '#src/recap/domain/ids.ts';
import { laneFrom } from '#src/recap/domain/lane.ts';
import { parsePid } from '#src/recap/domain/pid.ts';
import { LaneClaims } from '#src/recap/application/lane-claims.ts';
import { daemonCommands } from '#src/daemon/commands/index.ts';
import type { DaemonCore, Wired } from '#src/daemon/wired.ts';
import { newIdOf } from '#src/daemon/wired.ts';
import type { DaemonApiPort } from '#src/ports/daemon-commands.ts';
import { cursor, memoryStore, recordOps, storeRead } from '#test/db/support.ts';
import { add } from '#test/desktop-engine-world.ts';
import { paneId, tabId } from '#test/support/ids.ts';
import { boardSeeded, seenLane } from '#test/support/seen.ts';
import { viewRecord } from '#test/support/tab-view-records.ts';
import { paneIdOf, parseAgentKind } from '#src/recap/domain/ids.ts';
import { apiWorld, type ApiWorld } from '#test/support/api-world.ts';

export const TAB = tabId('w1:t1');
export const PANE = paneId('w1:p1');
export const SECOND = paneId('w1:p2');
export const STARTED: Instant = instant(1_700_000_000_000);

interface Loaded {
    readonly compactNote: 'ask' | 'skip';
    readonly compaction: { readonly target: CompactTarget };
}

export interface WorkOptions {
    readonly store?: Store;
    readonly startedAt?: Instant;
    readonly owner?: 'desktop' | 'terminal';
    readonly lanes?: readonly string[];
    readonly agent?: string;
    readonly target?: CompactTarget;
    readonly compactNote?: 'ask' | 'skip';
    readonly newId?: () => NonEmptyText;
}

export interface WorkRig {
    readonly world: ApiWorld;
    readonly store: Store;
    readonly bus: DaemonBus;
    readonly port: DaemonApiPort;
    readonly runs: CompactAsk[];
    readonly taken: HandoffAskRecord[];
    readonly typed: string[];
    readonly noted: string[];
    readonly lines: string[];
    readonly flags: { blocked: boolean };
    begin(pane: SessionKey, stage: ActiveStage): CompactionId;
    advance(id: CompactionId, stage: ActiveStage): void;
    finish(id: CompactionId, stage: EndStage): void;
    release(index: number): void;
    hold(): void;
    open(): void;
    answer(id: HandoffId, outcome: StoredHandoffOutcome): void;
    need(): NonEmptyText;
    close(): Promise<void>;
}

const lane = (pane: string, agent: string): ReturnType<typeof laneFrom> => laneFrom(seenLane({ paneId: pane, tabId: 'w1:t1', workspaceId: 'w1', agent, status: 'idle' }));

function seeded(options: WorkOptions): Store {
    const store = options.store ?? memoryStore();
    if (options.store !== undefined) { return store; }
    const lanes = options.lanes ?? ['w1:p1', 'w1:p2'];
    recordOps(store, { scope: TAB, at: instant(Date.now() - 60_000), cause: 'requested', backend: textOf('claude'), language: textOf('en'), costUsd: usdOf(0), error: null, sessions: [cursor('w1:p1')], tasks: [{ id: textOf('t1'), name: textOf('Login'), sessions: [paneIdOf('w1:p1')] }], ops: [{ task: textOf('t1'), ops: [add('needs', 'Which database do we use?')] }] });
    store.views.writeTab(viewRecord({ tab: 'w1:t1', column: null, at: Date.now(), lanes: lanes.map((pane) => ({ pane, agent: options.agent ?? 'claude', status: 'idle', title: 'login', cwd: '/repo' })) }));
    if (options.owner !== undefined) { store.tabHosts.claim(TAB, options.owner); }
    return store;
}

interface Gate {
    current: Promise<void>;
    open: () => void;
}

function runOf(gate: Gate, claims: LaneClaims, runs: CompactAsk[], releases: (() => void)[], ask: CompactAsk): Promise<void> {
    runs.push(ask);
    return gate.current.then(() => claimedRun(claims, releases, ask));
}

function claimedRun(claims: LaneClaims, releases: (() => void)[], ask: CompactAsk): Promise<void> {
    const { pane } = ask;
    if (pane !== null && claims.claim(pane, 'compaction') === 'taken') {
        claims.join(pane, ask);
        return Promise.resolve();
    }
    return new Promise((resolve) => { releases.push(() => { if (pane !== null) { claims.release(pane); } resolve(); }); });
}

function wiredOf(store: Store, options: WorkOptions, parts: Pick<WorkRig, 'runs' | 'taken' | 'typed' | 'noted' | 'flags'>, wiring: { readonly releases: (() => void)[]; readonly gate: Gate }, held: Map<string, Map<Text, Text | null>>): Wired {
    const { releases, gate } = wiring;
    const claims = new LaneClaims();
    const lanes = options.lanes ?? ['w1:p1', 'w1:p2'];
    const board: Board = { ...emptyBoard(), seeded: boardSeeded(true), lanes: new Map(lanes.map((pane) => [paneId(pane), lane(pane, options.agent ?? 'claude')])) };
    return {
        store, storeHost: 'terminal', router: { current: board, pushTo: (): void => undefined },
        claims,
        compaction: { run: (ask: CompactAsk): Promise<void> => runOf(gate, claims, parts.runs, releases, ask) },
        handoffs: { take: (rows: readonly HandoffAskRecord[]): Promise<void> => takeOf(store, parts.taken, releases, rows) },
        recaps: { flush: (): Promise<void> => Promise.resolve() }, transcripts: { readerFor: (): undefined => undefined },
        fleet: {
            agents: () => ({ askNote: (tab: string): Promise<{ kind: 'done' }> => { parts.noted.push(tab); return Promise.resolve({ kind: 'done' }); }, prompt: (pane: string, line: string): Promise<{ kind: 'sent' | 'blocked' }> => { parts.typed.push(`${pane}: ${line}`); return Promise.resolve({ kind: parts.flags.blocked ? 'blocked' : 'sent' }); }, status: (): Promise<{ kind: 'unknown' }> => Promise.resolve({ kind: 'unknown' }) }),
            layout: (): Promise<{ focused: string }> => Promise.resolve({ focused: 'w1:p1' }),
            report: (pane: string, tokens: ReadonlyMap<Text, Text | null>): Promise<{ kind: 'done' }> => { const current = held.get(pane) ?? new Map<Text, Text | null>(); tokens.forEach((value, name) => { if (value === null) { current.delete(name); } else { current.set(name, value); } }); held.set(pane, current); return Promise.resolve({ kind: 'done' }); },
            read: (pane: string): Promise<{ kind: 'tokens'; tokens: ReadonlyMap<Text, Text | null> }> => Promise.resolve({ kind: 'tokens', tokens: held.get(pane) ?? new Map() }),
        },
    } as unknown as Wired;
}

function takeOf(store: Store, taken: HandoffAskRecord[], releases: (() => void)[], rows: readonly HandoffAskRecord[]): Promise<void> {
    taken.push(...rows);
    for (const row of rows) {
        const hex = Buffer.from(handoffBytesOf(row.id) ?? new Uint8Array(16)).toString('hex').slice(-16);
        store.asks.record({ exchange: HANDOFF_EXCHANGE, requester: LOCAL_REQUESTER, id: must(requestId(hex, 'legacy-length')), pane: row.pane, at: row.at, ref: textOf(row.id) });
    }
    return new Promise((resolve) => { releases.push(resolve); });
}

export async function workRig(options: WorkOptions = {}): Promise<WorkRig> {
    const store = seeded(options);
    const parts = { runs: [] as CompactAsk[], taken: [] as HandoffAskRecord[], typed: [] as string[], noted: [] as string[], flags: { blocked: false } };
    const lines: string[] = [];
    const releases: (() => void)[] = [];
    const gate: Gate = { current: Promise.resolve(), open: (): void => undefined };
    const wired = wiredOf(store, options, parts, { releases, gate }, new Map());
    const dir: Directory = must(parseDirectory(mkdtempSync(join(tmpdir(), 'work-rig-'))));
    const startedAt = options.startedAt ?? STARTED;
    const config = { settingReader: (): (() => undefined) => (): undefined => undefined, loadSettings: (): Loaded => ({ compactNote: options.compactNote ?? 'skip', compaction: { target: options.target ?? { kind: 'focused' } } }), stateDirectory: (): Directory => dir, messagesOf: (): ReturnType<typeof messagesFor> => messagesFor('en') };
    const daemon = { log: (line: Text): void => { lines.push(line); }, deps: { self: must(parsePid(process.pid)), startedAt, timers: { sleep: (): Promise<void> => Promise.resolve() }, config } } as unknown as DaemonCore;
    const bus = new DaemonBus(() => startedAt);
    const port = daemonCommands({ wired: () => wired, daemon, bus, newId: options.newId ?? newIdOf, now: () => startedAt, log: (line) => { lines.push(line); } });
    const world = await apiWorld({ context: { bus, commands: port } });
    const need = (): NonEmptyText => must(parseNonEmptyText(String(storeRead(store.ledger.allOf({ scope: TAB, key: textOf('t1') }))[0]?.id)));
    return {
        world, store, bus, port, ...parts, lines,
        begin: (pane, stage) => store.compactions.begin({ tab: TAB, pane, agent: must(parseAgentKind('claude')), stage, at: startedAt, answer: parts.runs.findLast((run) => run.pane === pane)?.answer ?? null }),
        advance: (id, stage) => { store.compactions.advance(id, stage, { at: startedAt }); },
        finish: (id, stage) => { store.compactions.finish(id, { stage, at: startedAt }); },
        release: (index) => { releases[index]?.(); },
        hold: () => { gate.current = new Promise((resolve) => { gate.open = resolve; }); },
        open: () => { gate.open(); },
        answer: (id, outcome) => { store.handoffs.answerHandoff(id, outcome); },
        need, close: () => world.close(),
    };
}
