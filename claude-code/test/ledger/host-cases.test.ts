import { test } from 'node:test';
import { createFakeEngine } from '@stateforge-labs/session-ledger/testkit';
import { hostCases } from '../support/host-cases.ts';

for (const row of hostCases) {
    test(`${row.id} ${row.title}`, async () => {
        await row.run(createFakeEngine());
    });
}
