import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { cursorOf, instant, must, parseDirectory, sourcePathOf, textOf, usdOf } from '@stateforge-labs/session-ledger';
import type { RecordedRun } from '@stateforge-labs/session-ledger';
import type { Store } from '#src/adapters/db/database.ts';
import { openStateAt } from '#src/daemon/state.ts';
import type { Notice, NotifierPort } from '#src/ports/notifier.ts';
import { agentKind, paneId, tabId } from '#test/support/ids.ts';
import { scratchDir } from './support.ts';

const SOURCE = '/home/u/.claude/projects/-daemon-floor/7c1d2e3f-1111-2222-3333-444455556666.jsonl';

const quiet: NotifierPort = { notify: (): Promise<Notice> => Promise.resolve({ kind: 'shown' }) };

const lane = (tab: string, cursor: number): RecordedRun['sessions'][number] => ({
    key: paneId(tab.replace(':t', ':p')), agent: agentKind('claude'), transcript: sourcePathOf(SOURCE), cursor: cursorOf(cursor),
    tail: textOf(`${tab}@${String(cursor)}`), title: null, lastPrompt: null, harnessRecap: null,
});

const run = (tab: string, cursor: number, at: number): RecordedRun => ({
    scope: tabId(tab), at: instant(at), cause: 'turn-ended', backend: null, language: textOf('en'), costUsd: usdOf(0), error: null,
    sessions: [lane(tab, cursor)], tasks: [], changed: [], refused: [],
});

function readsOf(store: Store, tab: string): readonly { readonly from: number; readonly to: number }[] {
    return store.db.prepare('SELECT r.from_cursor AS "from", r.to_cursor AS "to" FROM run_read r JOIN transcript t ON t.id = r.transcript_id WHERE t.tab_id = ?')
        .all(tab).map((row) => ({ from: Number(row.from), to: Number(row.to) }));
}

async function withDaemonStore(name: string, body: (store: Store) => void): Promise<void> {
    const dir = scratchDir(name);
    try {
        const store = await openStateAt(must(parseDirectory(dir)), quiet, () => undefined);
        if (store === null) {
            assert.fail('the daemon opens its store');
        }
        try {
            body(store);
        } finally {
            store.close();
        }
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

test('the store the daemon opens starts a tab\'s first read of a shared session where another tab stopped reading it', async () => {
    await withDaemonStore('daemon-floor-shared', (store) => {
        store.records.advance({ scope: tabId('w1:t1'), at: instant(1_000), error: null, sessions: [lane('w1:t1', 10_000)] });
        store.records.recordRun(run('w2:t1', 12_000, 2_000));
        assert.deepEqual(readsOf(store, 'w2:t1'), [{ from: 10_000, to: 12_000 }]);
    });
});

test('the store the daemon opens keeps today\'s first read when no other tab shows the session', async () => {
    await withDaemonStore('daemon-floor-alone', (store) => {
        store.records.recordRun(run('w2:t1', 12_000, 2_000));
        assert.deepEqual(readsOf(store, 'w2:t1'), [{ from: 12_000, to: 12_000 }]);
    });
});
