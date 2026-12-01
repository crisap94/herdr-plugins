import { choice, customHarness } from '#test/fakes/harness-runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RecapWriter } from '#src/adapters/job/writer.ts';
import { extract, OLD_CONTRACT } from '@stateforge-labs/session-ledger';
import type { Extracted, Ground } from '@stateforge-labs/session-ledger';
import { gateName } from '@stateforge-labs/session-ledger';
import { LEDGER_GATES } from '@stateforge-labs/session-ledger';
import { useCommandOutput } from '#test/support/fake-commands.ts';
import { requestOf } from './support.ts';
import { brand } from '@stateforge-labs/session-ledger';
import { instant } from '@stateforge-labs/session-ledger';

const textOf = brand<string, 'Text'>;
const ground: Ground = {
    gates: LEDGER_GATES, now: instant(1), facts: new Map(),
    resolving: { tasks: [textOf('t1')], agents: [], taskOf: new Map(), turns: [], clock: { now: instant(1), zone: textOf('UTC') } },
    grounds: [{ key: textOf('t1'), scope: textOf('w1:t1'), shown: new Map(), open: [], closedLately: [], source: textOf('go'), language: textOf('en'), agents: [] }],
};

async function through(answer: (document: string) => string): Promise<Extracted> {
    const restore = useCommandOutput(answer);
    try {
        const writer = new RecapWriter(customHarness('writer', process.cwd(), 20_000), choice('', 'default'));
        return await extract(writer, requestOf({ entries: [{ role: 'user', text: textOf('go') }] }), ground);
    } finally {
        restore();
    }
}

test('a command that reads the version 2 document and prints operations is applied', async () => {
    const done = await through((document) => JSON.stringify({ ops: [{ op: 'add', section: 'goal', anchor: 'go', text: document.includes('<recap_input version="2">') && document.includes('<ledger/>') ? 'got the v2 document' : 'wrong document' }] }));
    assert.ok(done.kind === 'ops');
    assert.deepEqual(done.tasks[0]?.ops.map((op) => (op.op === 'add' ? op.text : '')), ['got the v2 document']);
});

test('a command may leave the anchor out: its add is kept without one (G11 does not judge a custom command)', async () => {
    const done = await through(() => JSON.stringify({ ops: [{ op: 'add', section: 'done', text: 'no anchor here' }] }));
    assert.ok(done.kind === 'ops');
    assert.deepEqual(done.tasks[0]?.ops.map((op) => (op.op === 'add' ? [op.text, op.anchor ?? null] : [])), [['no anchor here', null]]);
    assert.equal(done.stats.refused[gateName('G11')] ?? 0, 0);
});

test('a command that still prints the 1.x recap fails the run with the contract line, once, and stores nothing', async () => {
    const done = await through(() => JSON.stringify({ goal: 'old', now: [], needs: [], done: [], decisions: [], next: [], links: [] }));
    assert.deepEqual([done.kind, done.kind === 'failed' ? done.error : ''], ['failed', OLD_CONTRACT]);
});
