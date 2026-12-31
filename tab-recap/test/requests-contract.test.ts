import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { RequestPort } from '#src/ports/requests.ts';
import { paneId, tabId } from '#test/support/ids.ts';
import { textOf } from '@stateforge-labs/session-ledger';
import { memoryStore } from './db/support.ts';
import { MemoryRequests } from './fakes/requests.ts';

interface Subject {
    readonly name: string;
    readonly make: () => RequestPort;
}

const subjects: readonly Subject[] = [
    { name: 'SQLite', make: () => memoryStore().requests },
    { name: 'in-memory double', make: () => new MemoryRequests() },
];

const HANDOFF = { tab: tabId('w1:t1'), pane: paneId('w1:p1'), toPane: paneId('w1:p2'), note: textOf('the note'), refresh: 'refresh-first' as const, source: { kind: 'live' } as const };

for (const { name, make } of subjects) {
    test(`${name}: withdrawing a queued handoff removes it and reports it`, () => {
        const requests = make();
        const id = requests.requestHandoff({ ...HANDOFF, note: null, refresh: 'as-is' });
        assert.equal(requests.withdrawHandoff(id), 'withdrawn');
        assert.equal(requests.withdrawHandoff(id), 'not-found');
    });
}
