import { test } from 'node:test';
import assert from 'node:assert/strict';
import { instant } from '@stateforge-labs/session-ledger';
import { PaneSessionsRepository } from '#src/adapters/db/pane-sessions.ts';
import { SessionScopesRepository } from '#src/adapters/db/session-scopes.ts';
import { sessionKeyOfId, type ScopePair } from '#src/ports/session-scopes.ts';
import { memoryStore } from '#test/db/support.ts';
import { paneId, tabId } from '#test/support/ids.ts';
import { PANE_A, PANE_B, SESSION_A, SESSION_B, scopeOfSession, sessionId } from './agent-world.ts';

const VIEW = tabId('w1:t1');
const NEWER = 'a-session-0003';

const pairOf = (pane: string, session: string): ScopePair => ({ view: VIEW, pane: paneId(pane), scope: scopeOfSession(session), key: sessionKeyOfId(sessionId(session)) });

test('the sessions a pane held are the scope-lane rows of that pane, released ones included', () => {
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
        assert.deepEqual(new Set(sessions.heldBy(VIEW, paneId(PANE_A))), new Set([sessionId(SESSION_A), sessionId(NEWER)]));
        assert.deepEqual(sessions.heldBy(VIEW, paneId(PANE_B)), [sessionId(SESSION_B)]);
        assert.deepEqual(sessions.heldBy(VIEW, paneId('w9:p9')), []);
    } finally {
        store.close();
    }
});
