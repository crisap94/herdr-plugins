import { textOf } from '@stateforge-labs/session-ledger';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryStore } from './support.ts';
import { tabId, paneId } from '#test/support/ids.ts';
import { countOfRows, requestRows } from '#test/support/request-rows.ts';

test('a refresh, a visibility, a compaction, a curation and a handoff each write one row of their own kind', () => {
    const store = memoryStore();
    store.requests.request(tabId('w1:t1'));
    store.requests.requestVisibility({ target: paneId('w1:t1'), visibility: 'hidden' });
    store.requests.requestCompact({ tab: tabId('w1:t1'), pane: paneId('w1:p2'), note: textOf('the retry test') });
    store.requests.requestCurate(tabId('w1:t7'));
    store.requests.requestHandoff({ tab: tabId('w1:t1'), pane: paneId('w1:p1'), toPane: paneId('w1:p2'), note: null, refresh: 'as-is', source: { kind: 'live' } });
    assert.equal(countOfRows(store), 5);
    const rows = requestRows(store);
    assert.deepEqual(rows.refreshes(), ['w1:t1']);
    assert.deepEqual(rows.visibilities(), [{ target: 'w1:t1', visibility: 'hidden' }]);
    assert.deepEqual(rows.compactions(), [{ tab: 'w1:t1', pane: 'w1:p2', note: 'the retry test', origin: 'operator' }]);
    assert.deepEqual(rows.curations(), ['w1:t7']);
    assert.equal(rows.handoffs().length, 1);
});

test('a compaction keeps its origin and its answer id', () => {
    const store = memoryStore();
    store.requests.requestCompact({ tab: tabId('w1:t1'), pane: paneId('w1:p3'), note: null, origin: 'auto' });
    store.requests.requestCompact({ tab: tabId('w1:t1'), pane: paneId('w1:p2'), note: null, answer: textOf('r9') });
    assert.deepEqual(requestRows(store).compactions().map((row) => [row.origin, row.answer ?? null]), [['auto', null], ['operator', 'r9']]);
});
