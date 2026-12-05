import { test } from 'node:test';
import assert from 'node:assert/strict';
import { instant } from '@stateforge-labs/session-ledger';
import type { HeldSession } from '#src/recap/domain/held-sessions.ts';
import { PaneSessionsRepository } from '#src/adapters/db/pane-sessions.ts';
import { SessionScopesRepository } from '#src/adapters/db/session-scopes.ts';
import { sessionKeyOfId, type ScopePair } from '#src/ports/session-scopes.ts';
import { memoryStore } from '#test/db/support.ts';
import { paneId, tabId } from '#test/support/ids.ts';
import { BoardCallers } from '#src/adapters/agent/callers.ts';
import type { Board } from '#src/recap/domain/board.ts';
import { MemoryScopeBook } from '#src/engine/scope-book.ts';
import { PANE_A, PANE_B, SESSION_A, SESSION_B, boardOf, claim, laneOf, scopeOfSession, sessionId } from './agent-world.ts';

const VIEW = tabId('w1:t1');
const NEWER = 'a-session-0003';

const seen = (session: string, firstSeen: number, lastSeen: number): HeldSession => ({ session: sessionId(session), firstSeen: instant(firstSeen), lastSeen: instant(lastSeen) });

const pairOf = (pane: string, session: string): ScopePair => ({ view: VIEW, pane: paneId(pane), scope: scopeOfSession(session), key: sessionKeyOfId(sessionId(session)) });

test('the sessions a pane held are the scope-lane rows of that pane with their first and last seen times, released ones included', () => {
    const store = memoryStore();
    try {
        for (const id of [VIEW, scopeOfSession(SESSION_A), scopeOfSession(NEWER), scopeOfSession(SESSION_B)]) {
            store.db.exec(`INSERT INTO tab (id, first_seen, last_seen) VALUES ('${id}', 1, 1)`);
        }
        const rows = new SessionScopesRepository(store.db, () => undefined);
        rows.held(pairOf(PANE_A, SESSION_A), instant(1_000));
        rows.released(pairOf(PANE_A, SESSION_A), instant(2_000));
        rows.held(pairOf(PANE_A, NEWER), instant(2_000));
        rows.held(pairOf(PANE_B, SESSION_B), instant(1_000));
        const sessions = new PaneSessionsRepository(store.db);
        assert.deepEqual(new Set(sessions.heldBy(VIEW, paneId(PANE_A))), new Set([seen(SESSION_A, 1_000, 1_000), seen(NEWER, 2_000, 2_000)]));
        assert.deepEqual(sessions.heldBy(VIEW, paneId(PANE_B)), [seen(SESSION_B, 1_000, 1_000)]);
        assert.deepEqual(sessions.heldBy(VIEW, paneId('w9:p9')), []);
    } finally {
        store.close();
    }
});

function paneRows(store: ReturnType<typeof memoryStore>): SessionScopesRepository {
    for (const id of [VIEW, scopeOfSession(SESSION_A), scopeOfSession(NEWER)]) {
        store.db.exec(`INSERT INTO tab (id, first_seen, last_seen) VALUES ('${id}', 1, 1)`);
    }
    return new SessionScopesRepository(store.db, () => undefined);
}

function resolvedOver(store: ReturnType<typeof memoryStore>, current: string, claimed: string): string {
    const book = new MemoryScopeBook();
    book.enable();
    const lanes = [laneOf(PANE_A, 'w1:t1', current)];
    const callers = new BoardCallers({ board: (): Board => boardOf(...lanes), targets: book, held: new PaneSessionsRepository(store.db) });
    const resolved = callers.resolve(claim(PANE_A, claimed));
    return resolved.kind === 'refused' ? resolved.reason : resolved.kind;
}

test('through the stored rows a /clear leaves the old id valid and a pane that went back and forth does not', () => {
    const cleared = memoryStore();
    const alternating = memoryStore();
    try {
        const first = paneRows(cleared);
        first.held(pairOf(PANE_A, SESSION_A), instant(1_000));
        first.released(pairOf(PANE_A, SESSION_A), instant(2_000));
        first.held(pairOf(PANE_A, NEWER), instant(2_000));
        assert.equal(resolvedOver(cleared, NEWER, SESSION_A), 'caller');
        const second = paneRows(alternating);
        second.held(pairOf(PANE_A, SESSION_A), instant(1_000));
        second.released(pairOf(PANE_A, SESSION_A), instant(2_000));
        second.held(pairOf(PANE_A, NEWER), instant(2_000));
        second.released(pairOf(PANE_A, NEWER), instant(3_000));
        second.held(pairOf(PANE_A, SESSION_A), instant(3_000));
        second.released(pairOf(PANE_A, SESSION_A), instant(4_000));
        second.held(pairOf(PANE_A, NEWER), instant(4_000));
        assert.equal(resolvedOver(alternating, NEWER, SESSION_A), 'session-mismatch');
    } finally {
        cleared.close();
        alternating.close();
    }
});
