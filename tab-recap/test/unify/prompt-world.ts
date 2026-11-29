import { RecapJob, brand, countOf, cursorOf, duration, grewOf, instant, must, parseCount, parseDirectory, parseText, sourcePathOf, textOf } from '@stateforge-labs/session-ledger';
import type { ChunkResult, LegacySessionReader as SessionReader, LegacyWriter as Writer, Located, Operation, PromptResult, RecapRequest, Text, Written } from '@stateforge-labs/session-ledger';
import { mintFactId } from '#src/adapters/db/ledger-rows.ts';
import { storeOver, type Store } from '#src/adapters/db/database.ts';
import { openDatabase } from '#src/adapters/db/open.ts';
import { MIGRATIONS } from '#src/adapters/db/schema/index.ts';
import type { Migration } from '#src/adapters/db/schema/migration.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import type { WorktreeStatus } from '#src/recap/domain/worktree.ts';
import { promptText } from '#src/adapters/job/prompts/recap-prompt.ts';
import { checkedLedger, checkedRecords } from '#src/ports/guarded-reads.ts';
import { laneFrom, seatOf } from '#src/recap/domain/lane.ts';
import { registryWith } from '#test/fakes/transcript-registry.ts';
import { agentKind, paneId, tabId } from '#test/support/ids.ts';
import { hiddenStateOf, seenLane } from '#test/support/seen.ts';
import { NO_REPOS } from '#test/support.ts';
import { recordOps } from '#test/db/support.ts';

export const NOW = Date.parse('2026-11-01T10:00:00Z');
export const DESKTOP_SOURCE = '/home/u/.claude/projects/-desk/9b35eba4-1111-2222-3333-444455556666.jsonl';
export const TERMINAL_SOURCE = '/home/u/.claude/projects/-term/7c35eba4-1111-2222-3333-444455556666.jsonl';
export const DESKTOP_ONE = 'tb00000000000000000000000000000001';
export const DESKTOP_TWO = 'tb00000000000000000000000000000002';
export const SHARED_ROOT = '/w/shared';

export interface Lane {
    readonly tab: string;
    readonly pane: string;
    readonly workspace: string;
}

interface Recorded {
    readonly requests: RecapRequest[];
    readonly seen: { cursors: number[] };
}

export const add = (section: 'done' | 'next' | 'decisions' | 'goal' | 'needs' | 'now', text: string, why: string | null = null): Operation => ({ op: 'add', section, text: textOf(text), why: why === null ? null : textOf(why), ref: null, at: null, agent: null });

function reader(source: string, seen: Recorded['seen'], position: number): SessionReader {
    return {
        agent: agentKind('claude'),
        inFlight: { kind: 'unsupported', why: 'unregistered-reader' },
        locate: (): Promise<Located> => Promise.resolve({ kind: 'located', source: sourcePathOf(source) }),
        latestPrompt: (): Promise<PromptResult> => Promise.resolve({ kind: 'prompt', text: null }),
        read: (_source: string, from: { readonly cursor: number }): Promise<ChunkResult> => {
            seen.cursors.push(from.cursor);
            return Promise.resolve({ kind: 'chunk', entries: [{ role: 'user', text: textOf('keep going') }], title: null, lastPrompt: null, harnessRecap: null, notes: [], position: { cursor: cursorOf(position), tail: null }, grew: grewOf(true) });
        },
    };
}

export function jobOver(store: Store, recorded: Recorded, source: string = DESKTOP_SOURCE): RecapJob {
    const summarizer: Writer = {
        backend: textOf('fake'),
        contract: 'strict',
        write: (request: RecapRequest): Promise<Written> => { recorded.requests.push(request); return Promise.resolve({ kind: 'written', text: textOf(JSON.stringify({ ops: [] })), costUsd: brand<number, 'Usd'>(0) }); },
    };
    return new RecapJob({
        writerView: (): { readonly kind: 'full' } => ({ kind: 'full' }), mint: mintFactId, repos: NO_REPOS, transcripts: registryWith({ claude: reader(source, recorded.seen, 900) }),
        records: checkedRecords(store.records), ledger: checkedLedger(store.ledger), clock: { now: (): ReturnType<typeof instant> => instant(NOW) }, summarizer: (): Writer => summarizer,
        language: (): Text => brand<string, 'Text'>('en'), log: (): void => undefined,
    });
}

const seatFor = (lane: Lane, session: string): ReturnType<typeof seatOf> => seatOf(laneFrom(seenLane({ paneId: lane.pane, tabId: lane.tab, workspaceId: lane.workspace, agent: 'claude', session })));

export function desktopTab(store: Pick<Store, 'records' | 'ledger'>, lane: Lane, source: string = DESKTOP_SOURCE): void {
    recordOps(store, {
        scope: tabId(lane.tab), at: instant(NOW - 3_600_000), cause: 'requested', backend: textOf('claude'), language: textOf('en'), costUsd: brand<number, 'Usd'>(0), error: null,
        sessions: [{ key: paneId(lane.pane), agent: agentKind('claude'), transcript: sourcePathOf(source), cursor: cursorOf(500), tail: textOf('desk-tail'), title: null, lastPrompt: null, harnessRecap: null }],
        tasks: [{ id: textOf('t1'), name: textOf('Desktop work'), sessions: [paneId(lane.pane)] }],
        ops: [{ task: textOf('t1'), ops: [add('goal', 'ship the desktop port'), add('now', 'wiring the reader'), add('needs', 'owner decides the name'), add('decisions', 'keep one store', 'two writers would race'), add('next', 'write the docs'), add('done', 'port written')] }],
    });
}

export const TERMINAL_LANE: Lane = { tab: 'w1:t1', pane: 'w1:p1', workspace: 'w1' };
export const SECOND_TERMINAL_LANE: Lane = { tab: 'w2:t1', pane: 'w2:p1', workspace: 'w2' };
export const DESKTOP_LANE: Lane = { tab: DESKTOP_ONE, pane: 't19', workspace: 'desk' };
export const SECOND_DESKTOP_LANE: Lane = { tab: DESKTOP_TWO, pane: 'homelab-lxc/t9', workspace: 'desk' };

export function storeAt(path: string, migrations: readonly Migration[] = MIGRATIONS): Store {
    const opened = openDatabase(fsPathOf(path), migrations);
    if (opened.kind !== 'ready') {
        throw new Error(`the fixture store at ${path} is ${opened.kind}`);
    }
    return storeOver(opened.db);
}

const statusOf = (root: string, branch: string, tracked: number): WorktreeStatus => ({ root: must(parseDirectory(root)), branch: must(parseText(branch)), ahead: countOf(1), tracked: must(parseCount(tracked)), untracked: null, at: instant(NOW - 60_000) });

function laneView(store: Store, lane: Lane, title: string): void {
    store.views.writeTab({ tab: tabId(lane.tab), column: null, lanes: [{ pane: paneId(lane.pane), agent: agentKind('claude'), status: textOf('idle'), title: textOf(title), cwd: textOf('/w/repo') }], at: instant(NOW - 1_800_000) });
}

function secondRun(store: Store, lane: Lane, source: string, text: string): void {
    const at = NOW - 1_200_000;
    recordOps(store, {
        scope: tabId(lane.tab), at: instant(at), cause: 'turn-ended', backend: textOf('claude'), language: textOf('en'), costUsd: brand<number, 'Usd'>(0), error: null,
        sessions: [{ key: paneId(lane.pane), agent: agentKind('claude'), transcript: sourcePathOf(source), cursor: cursorOf(300), tail: null, title: null, lastPrompt: null, harnessRecap: null }],
        tasks: [{ id: textOf('t1'), name: textOf('Second work'), sessions: [paneId(lane.pane)] }],
        ops: [{ task: textOf('t1'), ops: [add('goal', text), add('done', `${text} done`)] }],
        marks: [{ key: paneId(lane.pane), at: instant(at - 1000), cursor: countOf(200), tokensBefore: countOf(800_000), tokensAfter: countOf(14_000), tookMs: duration(15_588) }],
    });
}

export function terminalFixture(store: Store): void {
    desktopTab(store, TERMINAL_LANE, TERMINAL_SOURCE);
    secondRun(store, SECOND_TERMINAL_LANE, '/home/u/.claude/projects/-term/second.jsonl', 'ship the terminal port');
    laneView(store, TERMINAL_LANE, 'terminal one');
    laneView(store, SECOND_TERMINAL_LANE, 'terminal two');
    store.closedLanes.record({ tab: tabId(TERMINAL_LANE.tab), pane: paneId('w1:p9'), agent: agentKind('claude'), since: null, cwd: null, closedAt: instant(NOW - 900_000) });
    store.visibility.writeHidden(hiddenStateOf({ all: false, hidden: [SECOND_TERMINAL_LANE.tab], shown: [] }));
    store.requests.request(tabId(TERMINAL_LANE.tab));
    store.worktrees.write(statusOf(SHARED_ROOT, 'main', 3));
}

export function desktopFixture(store: Store): void {
    desktopTab(store, DESKTOP_LANE, DESKTOP_SOURCE);
    secondRun(store, SECOND_DESKTOP_LANE, '/home/u/.claude/projects/-desk/second.jsonl', 'ship the lxc port');
    laneView(store, DESKTOP_LANE, 'desktop one');
    laneView(store, SECOND_DESKTOP_LANE, 'desktop two');
    store.visibility.writeHidden(hiddenStateOf({ all: true, hidden: [DESKTOP_ONE], shown: [] }));
    store.requests.request(tabId(DESKTOP_LANE.tab));
    store.worktrees.write(statusOf(SHARED_ROOT, 'desktop-branch', 9));
    store.worktrees.write(statusOf('/w/desk', 'desk', 2));
}

export function claimAsTerminal(store: Store, tab: string): void {
    store.db.prepare("INSERT INTO tab_host (tab_id, host) VALUES (?, 'terminal')").run(tab);
}

export async function promptOf(store: Store, lane: Lane, session: string, source: string = DESKTOP_SOURCE): Promise<string> {
    const recorded: Recorded = { requests: [], seen: { cursors: [] } };
    const job = jobOver(store, recorded, source);
    job.request(tabId(lane.tab), [seatFor(lane, session)], 'requested');
    await job.idle(tabId(lane.tab));
    const [request] = recorded.requests;
    if (request === undefined) {
        throw new Error('the writer was never asked');
    }
    return promptText(request);
}
