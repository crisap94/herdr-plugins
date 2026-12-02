import { brand, cursorOf, instant, sourcePathOf, textOf, type SessionCursor } from '@stateforge-labs/session-ledger';
import { storeOver, type Store } from '#src/adapters/db/database.ts';
import { openDatabase } from '#src/adapters/db/open.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { scopedStore } from '#src/adapters/db/scoped-reads.ts';
import { knownOr } from '#src/ports/guarded-reads.ts';
import { laneFrom, type FollowedSession } from '#src/recap/domain/lane.ts';
import { recordOps } from '#test/db/support.ts';
import { agentKind, paneId, tabId } from '#test/support/ids.ts';
import { seenLane } from '#test/support/seen.ts';
import { add } from './prompt-world.ts';

export const SPLIT_SESSION = '9b35eba4-1111-2222-3333-444455556666';
export const PAIR_SESSION = '2653579c-1111-2222-3333-444455556666';
export const RETIRED_SESSION = '1bc075e5-1111-2222-3333-444455556666';
export const ADOPT_START = Date.parse('2026-11-24T10:00:00Z');

export const scopeOfSession = (session: string): string => `ss:claude:${session}`;
export const sourceIn = (dir: string, session: string): string => `${dir}/-adopt/${session}.jsonl`;

export interface Reader {
    readonly tab: string;
    readonly pane: string;
}

export interface Read {
    readonly from: number;
    readonly to: number;
    readonly minute: number;
    readonly facts: number;
    readonly start?: number;
    readonly name?: string;
}

export const SPLIT = {
    desk: { tab: 'tbe20c94000000000000000000000001', pane: 't7' },
    w29: { tab: 'w29:t1', pane: 'w29:p1' },
    w2A: { tab: 'w2A:t1', pane: 'w2A:p1' },
    w2C: { tab: 'w2C:t1', pane: 'w2C:p1' },
} as const;

export const PAIR = { tui: { tab: 'w2Q:t1', pane: 'w2Q:p1' }, desk: { tab: 'tb320d05000000000000000000000001', pane: 't5' } } as const;

export const RETIRED = { tui: { tab: 'w2K:t1', pane: 'w2K:p1' }, desk: { tab: 'tb4b5650000000000000000000000001', pane: 't3' } } as const;

const cursorAt = (source: string, reader: Reader, at: number): SessionCursor => ({ key: paneId(reader.pane), agent: agentKind('claude'), transcript: sourcePathOf(source), cursor: cursorOf(at), tail: null, title: null, lastPrompt: null, harnessRecap: null });

export const factText = (reader: Reader, minute: number, n: number): string => `${reader.tab} minute ${minute} item ${n}`;

export function readBy(store: Store, source: string, reader: Reader, read: Read): void {
    const scope = tabId(reader.tab);
    const at = instant((read.start ?? ADOPT_START) + read.minute * 60_000);
    store.records.advance({ scope, at: instant(at - 1), error: null, sessions: [cursorAt(source, reader, read.from)] });
    const ops = Array.from({ length: read.facts }, (_, n) => add(n % 2 === 0 ? 'next' : 'needs', factText(reader, read.minute, n)));
    recordOps(store, {
        scope, at, cause: 'turn-ended', backend: textOf('claude'), language: textOf('en'), costUsd: brand<number, 'Usd'>(0), error: null,
        sessions: [cursorAt(source, reader, read.to)], tasks: [{ id: textOf('t1'), name: textOf(read.name ?? `${reader.tab} work`), sessions: [paneId(reader.pane)] }], ops: [{ task: textOf('t1'), ops }],
    });
}

export function retire(store: Store, reader: Reader, minute: number): void {
    store.retention.retire(tabId(reader.tab), instant(ADOPT_START + minute * 60_000));
}

export function splitFixture(store: Store, source: string, bounds: readonly number[] = [0, 100, 200, 300, 400, 500, 600]): void {
    const b = (at: number): number => bounds[at] ?? 0;
    readBy(store, source, SPLIT.desk, { from: b(0), to: b(1), minute: 10, facts: 3 });
    readBy(store, source, SPLIT.desk, { from: b(1), to: b(2), minute: 20, facts: 3 });
    readBy(store, source, SPLIT.w29, { from: b(1), to: b(2), minute: 30, facts: 4 });
    readBy(store, source, SPLIT.w29, { from: b(2), to: b(3), minute: 40, facts: 2 });
    readBy(store, source, SPLIT.w2A, { from: b(4), to: b(6), minute: 50, facts: 3 });
    retire(store, SPLIT.w2A, 55);
    readBy(store, source, SPLIT.w2C, { from: b(3), to: b(4), minute: 60, facts: 2 });
}

export const SPLIT_ADOPTED = 10;
export const SPLIT_SHADOWED = 4;

export function pairFixture(store: Store, source: string, start = ADOPT_START, bounds: readonly number[] = [0, 500, 520]): void {
    readBy(store, source, PAIR.tui, { from: bounds[0] ?? 0, to: bounds[1] ?? 0, minute: 10, facts: 12, start });
    readBy(store, source, PAIR.desk, { from: bounds[1] ?? 0, to: bounds[2] ?? 0, minute: 20, facts: 3, start });
}

export function retiredFixture(store: Store, source: string, retiredFacts = 97): void {
    readBy(store, source, RETIRED.tui, { from: 0, to: 900, minute: 10, facts: retiredFacts });
    retire(store, RETIRED.tui, 20);
    readBy(store, source, RETIRED.desk, { from: 900, to: 950, minute: 30, facts: 18 });
}

export const laneOfReader = (reader: Reader, session: string): FollowedSession =>
    laneFrom(seenLane({ paneId: reader.pane, tabId: reader.tab, workspaceId: reader.tab.split(':')[0] ?? 'desk', agent: 'claude', session }));

export function shownFacts(store: Store, view: string): readonly string[] {
    const scoped = scopedStore(store);
    const recap = knownOr(scoped.records.readRecap(tabId(view)), null);
    return (recap?.tasks ?? []).flatMap((task) => knownOr(scoped.ledger.openOf({ scope: tabId(view), key: task.id }), []).map((fact) => fact.text));
}

export const countIn = (store: Store, query: string): number => Number(store.db.prepare(query).get()?.['n'] ?? 0);

export function storeOnClock(path: string, now: () => number, log: (line: string) => void = (): void => undefined): Store {
    const opened = openDatabase(fsPathOf(path));
    if (opened.kind !== 'ready') {
        throw new Error(`the adoption store at ${path} is ${opened.kind}`);
    }
    return storeOver(opened.db, { now: () => instant(now()), log });
}

export const storeWithClock = (path: string, now: number, log: (line: string) => void = (): void => undefined): Store => storeOnClock(path, () => now, log);
