import { RecapJob, brand, cursorOf, grewOf, instant, sourcePathOf, textOf } from '@stateforge-labs/session-ledger';
import type { ChunkResult, FactId, Instant, LegacySessionReader as SessionReader, LegacyWriter as Writer, Located, PromptResult, RecapRequest, Text, Written } from '@stateforge-labs/session-ledger';
import { storeOver, type Store } from '#src/adapters/db/database.ts';
import { mintFactId } from '#src/adapters/db/ledger-rows.ts';
import { openDatabase } from '#src/adapters/db/open.ts';
import { promptText } from '#src/adapters/job/prompts/recap-prompt.ts';
import { checkedLedger, checkedRecords, isUnknownRead } from '#src/ports/guarded-reads.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { laneFrom, seatOf, type FollowedSession } from '#src/recap/domain/lane.ts';
import { recordOps } from '#test/db/support.ts';
import { registryWith } from '#test/fakes/transcript-registry.ts';
import { agentKind, paneId, tabId } from '#test/support/ids.ts';
import { seenLane } from '#test/support/seen.ts';
import { NO_REPOS } from '#test/support.ts';
import { NOW, TERMINAL_LANE, add, desktopTab, type Lane } from './prompt-world.ts';

export const GOLDEN_A = 'c3005eba-1111-2222-3333-444455556666';
export const GOLDEN_B = 'd4005eba-1111-2222-3333-444455556666';
export const sourceOfSession = (session: string): string => `/home/u/.claude/projects/-term/${session}.jsonl`;

export function goldenStore(path: string): Store {
    const opened = openDatabase(fsPathOf(path));
    if (opened.kind !== 'ready') {
        throw new Error(`the golden store at ${path} is ${opened.kind}`);
    }
    return storeOver(opened.db, { now: (): Instant => instant(NOW) });
}

export const laneOn = (lane: Lane, session: string): FollowedSession => laneFrom(seenLane({ paneId: lane.pane, tabId: lane.tab, workspaceId: lane.workspace, agent: 'claude', session }));

function reader(source: string): SessionReader {
    return {
        agent: agentKind('claude'),
        inFlight: { kind: 'unsupported', why: 'unregistered-reader' },
        locate: (): Promise<Located> => Promise.resolve({ kind: 'located', source: sourcePathOf(source) }),
        latestPrompt: (): Promise<PromptResult> => Promise.resolve({ kind: 'prompt', text: null }),
        read: (): Promise<ChunkResult> => Promise.resolve({ kind: 'chunk', entries: [{ role: 'user', text: textOf('keep going') }], title: null, lastPrompt: null, harnessRecap: null, notes: [], position: { cursor: cursorOf(900), tail: null }, grew: grewOf(true) }),
    };
}

export async function nextPrompt(store: Store, scope: string, seat: FollowedSession, source: string, wrap: (inner: Writer) => Writer = (inner) => inner): Promise<string> {
    const requests: RecapRequest[] = [];
    const recording: Writer = { backend: textOf('fake'), contract: 'strict', write: (request): Promise<Written> => { requests.push(request); return Promise.resolve({ kind: 'written', text: textOf(JSON.stringify({ ops: [] })), costUsd: brand<number, 'Usd'>(0) }); } };
    const summarizer = wrap(recording);
    const job = new RecapJob({
        writerView: (): { readonly kind: 'full' } => ({ kind: 'full' }), mint: mintFactId, repos: NO_REPOS, transcripts: registryWith({ claude: reader(source) }),
        records: checkedRecords(store.records), ledger: checkedLedger(store.ledger), clock: { now: (): Instant => instant(NOW) }, summarizer: (): Writer => summarizer,
        language: (): Text => brand<string, 'Text'>('en'), log: (): void => undefined,
    });
    job.request(tabId(scope), [seatOf(seat)], 'requested');
    await job.idle(tabId(scope));
    const [request] = requests;
    if (request === undefined) {
        throw new Error('the writer was never asked');
    }
    return promptText(request);
}

export function originTab(store: Store): void {
    desktopTab(store, TERMINAL_LANE, sourceOfSession(GOLDEN_A));
}

export function switchedTab(store: Store): void {
    const tab = tabId(TERMINAL_LANE.tab);
    const session = { key: paneId(TERMINAL_LANE.pane), agent: agentKind('claude'), transcript: sourcePathOf(sourceOfSession(GOLDEN_A)), cursor: cursorOf(400), tail: textOf('switch-tail'), title: null, lastPrompt: null, harnessRecap: null };
    const base = { scope: tab, cause: 'turn-ended', backend: textOf('claude'), language: textOf('en'), costUsd: brand<number, 'Usd'>(0), error: null } as const;
    const tasks = [{ id: textOf('t1'), name: textOf('Switched work'), sessions: [paneId(TERMINAL_LANE.pane)] }];
    recordOps(store, { ...base, at: instant(NOW - 5_400_000), sessions: [session], tasks, ops: [{ task: textOf('t1'), ops: [add('goal', 'keep the story'), add('now', 'tied one'), add('now', 'tied two'), add('needs', 'owner picks a date'), add('next', 'close the gap'), add('next', 'stale step')] }] });
    const open = store.ledger.openOf({ scope: tab, key: textOf('t1') });
    const stale = isUnknownRead(open) ? undefined : open.find((fact) => fact.text === 'stale step');
    if (stale === undefined) {
        throw new Error('the stale fact was written');
    }
    const close = { op: 'close', id: stale.id as FactId, why: 'done' } as const;
    recordOps(store, { ...base, at: instant(NOW - 1_800_000), sessions: [{ ...session, cursor: cursorOf(450) }], tasks, ops: [{ task: textOf('t1'), ops: [close] }] });
}
