import { instant } from '@stateforge-labs/session-ledger';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AskBookRepository } from '#src/adapters/db/ask-ledger.ts';
import { HandoffQueueRepository } from '#src/adapters/db/handoff-queue.ts';
import type { Store } from '#src/adapters/db/database.ts';
import type { AskDraft } from '#src/ports/ask-ledger.ts';
import type { HandoffAsk, HandoffAskRecord } from '#src/ports/requests.ts';
import { toolName } from '@stateforge-labs/herdr-sdk/pane-tokens';
import { must } from '@stateforge-labs/session-ledger';
import { HANDOFF_EXCHANGE } from '#src/recap/domain/handoff.ts';
import { paneId, tabId } from '#test/support/ids.ts';
import { parseText } from '@stateforge-labs/session-ledger';
import { memoryStore } from './db/support.ts';
import { rid } from './fakes/ask-ledger.ts';
import { countOfRows } from '#test/support/request-rows.ts';

const ask: AskDraft = { exchange: HANDOFF_EXCHANGE, requester: must(toolName('coordinator')), id: rid('h1'), pane: paneId('w1:p1'), at: instant(1), ref: null };

const request: HandoffAsk = { tab: tabId('w1:t1'), pane: paneId('w1:p1'), toPane: paneId('w1:p2'), note: null, refresh: 'as-is', source: { kind: 'live' }, answer: must(parseText('h1')) };

const queueOf = (store: Store, started: HandoffAskRecord[]): HandoffQueueRepository => new HandoffQueueRepository(store.db, store.asks, { now: () => instant(5), start: (row) => { started.push(row); } });

test('a queued handoff records its ask, attaches the handoff id to the ask, hands the record to the runner and writes no request row', () => {
    const store = memoryStore();
    const started: HandoffAskRecord[] = [];
    queueOf(store, started).queueHandoff(ask, request);
    const [row] = started;
    assert.ok(row);
    assert.equal(started.length, 1);
    assert.equal(row.answer, 'h1');
    assert.equal(row.at, 5);
    assert.deepEqual(store.asks.unfinished().map((each) => each.ref), [String(row.id)]);
    assert.equal(countOfRows(store), 0);
});

test('a failing attach leaves neither the ask nor a started handoff, and a restart finds no half state', () => {
    const store = memoryStore();
    const started: HandoffAskRecord[] = [];
    store.db.exec("CREATE TRIGGER refuse_attach BEFORE UPDATE OF ref ON ask BEGIN SELECT RAISE(ABORT, 'attach refused'); END");
    assert.throws(() => { queueOf(store, started).queueHandoff(ask, request); }, /attach refused/);
    assert.deepEqual([store.asks.unfinished(), started, new AskBookRepository(store.db).unfinished()], [[], [], []]);
});
