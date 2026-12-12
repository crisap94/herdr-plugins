import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { TAB, PANE, SECOND, workRig, type WorkRig } from '#test/support/work-rig.ts';
import { apiWorld, type Listener } from '#test/support/api-world.ts';
import { duration, unknown } from '@stateforge-labs/session-ledger';

const LISTENERS: readonly Listener[] = ['tcp', 'socket'];
const field = (value: unknown, key: string): unknown => (typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined);
const keyed = (key: string, body: object): { readonly body: object; readonly headers: Readonly<Record<string, string>> } => ({ body, headers: { 'Idempotency-Key': key } });

async function withRig(body: (rig: WorkRig) => Promise<void>): Promise<void> {
    const rig = await workRig({ owner: 'desktop' });
    try { await body(rig); } finally { await rig.close(); }
}

const lost = (): ReturnType<typeof unknown> => unknown({ why: 'timeout', after: duration(5) });

describe('Idempotency-Key', () => {
    for (const listener of LISTENERS) {
        test(`a repeated reply with the same key types once and answers the same body on ${listener}`, async () => {
            await withRig(async (rig) => {
                const path = `/api/v1/tabs/${String(TAB)}/needs/${String(rig.need())}/_/reply/`;
                const ask = keyed(`reply-${listener}`, { pane: String(PANE), text: 'use postgres' });
                const first = await rig.world.call(listener, 'POST', path, ask);
                const again = await rig.world.call(listener, 'POST', path, ask);
                assert.deepEqual([first.status, again.status], [202, 202]);
                assert.equal(again.text, first.text);
                assert.deepEqual(rig.typed, ['w1:p1: use postgres']);
            });
        });
    }

    test('the same key with another body answers 409009 and types nothing more', async () => {
        await withRig(async (rig) => {
            const path = `/api/v1/tabs/${String(TAB)}/needs/${String(rig.need())}/_/reply/`;
            await rig.world.call('tcp', 'POST', path, keyed('k1', { pane: String(PANE), text: 'one' }));
            const other = await rig.world.call('tcp', 'POST', path, keyed('k1', { pane: String(PANE), text: 'two' }));
            assert.deepEqual([other.status, field(other.json(), 'code'), field(other.json(), 'error')], [409, 409009, 'idempotency-key-reused']);
            assert.deepEqual(rig.typed, ['w1:p1: one']);
        });
    });

    test('a call with no key, or with another key, is a new call', async () => {
        await withRig(async (rig) => {
            const body = { tab: String(TAB), pane: String(PANE) };
            await rig.world.call('tcp', 'POST', '/api/v1/compactions/', { body });
            await rig.world.call('tcp', 'POST', '/api/v1/compactions/', { body });
            await rig.world.call('tcp', 'POST', '/api/v1/compactions/', keyed('a', body));
            await rig.world.call('tcp', 'POST', '/api/v1/compactions/', keyed('b', body));
            assert.equal(rig.runs.length, 4);
        });
    });

    test('two calls with one key at the same time start one run', async () => {
        await withRig(async (rig) => {
            const body = { tab: String(TAB), pane: String(PANE) };
            const [left, right] = await Promise.all([rig.world.call('tcp', 'POST', '/api/v1/compactions/', keyed('race', body)), rig.world.call('socket', 'POST', '/api/v1/compactions/', keyed('race', body))]);
            assert.deepEqual([left.status, right.status], [202, 202]);
            assert.equal(left.text, right.text);
            assert.equal(rig.runs.length, 1);
        });
    });

    test('a repeated compaction create and handoff create each start once and answer the first body', async () => {
        await withRig(async (rig) => {
            const compact = keyed('c1', { tab: String(TAB), pane: String(PANE) });
            const first = await rig.world.call('tcp', 'POST', '/api/v1/compactions/', compact);
            const again = await rig.world.call('tcp', 'POST', '/api/v1/compactions/', compact);
            assert.equal(again.text, first.text);
            assert.equal(rig.runs.length, 1);
            const hand = keyed('h1', { tab: String(TAB), from: String(PANE), to: String(SECOND) });
            const made = await rig.world.call('tcp', 'POST', '/api/v1/handoffs/', hand);
            const repeated = await rig.world.call('tcp', 'POST', '/api/v1/handoffs/', hand);
            assert.equal(repeated.text, made.text);
            assert.equal(rig.taken.length, 1);
            const changed = await rig.world.call('tcp', 'POST', '/api/v1/handoffs/', keyed('h1', { tab: String(TAB), from: String(SECOND), to: String(PANE) }));
            assert.equal(field(changed.json(), 'code'), 409009);
        });
    });

    test('a key of one operation does not collide with the same key on another', async () => {
        await withRig(async (rig) => {
            const compact = await rig.world.call('tcp', 'POST', '/api/v1/compactions/', keyed('shared', { tab: String(TAB), pane: String(PANE) }));
            const hand = await rig.world.call('tcp', 'POST', '/api/v1/handoffs/', keyed('shared', { tab: String(TAB), from: String(PANE), to: String(SECOND) }));
            assert.deepEqual([compact.status, hand.status], [202, 202]);
        });
    });

    test('a refusal is kept under its key too: the retry gets the same refusal, not a second attempt', async () => {
        await withRig(async (rig) => {
            const path = `/api/v1/tabs/${String(TAB)}/needs/${String(rig.need())}/_/reply/`;
            const ask = keyed('r1', { pane: String(PANE), text: 'x'.repeat(4000) });
            const first = await rig.world.call('tcp', 'POST', path, ask);
            const again = await rig.world.call('tcp', 'POST', path, ask);
            assert.deepEqual([first.status, again.status, again.text], [400, 400, first.text]);
        });
    });

    test('a 503 from the reply command stays under its key, so a retry never types twice', async () => {
        const world = await apiWorld({ commands: { replyToNeed: async () => lost() } });
        try {
            const reply = keyed('r503', { pane: String(PANE), text: 'once' });
            const path = `/api/v1/tabs/${String(TAB)}/needs/need-1/_/reply/`;
            const [first, again] = [await world.call('tcp', 'POST', path, reply), await world.call('tcp', 'POST', path, reply)];
            assert.deepEqual([first.status, again.status, again.text], [503, 503, first.text]);
            assert.equal(world.commands.callsOf('replyToNeed').length, 1);
        } finally {
            await world.close();
        }
    });

    test('a refusal that proves nothing was typed is not kept: a blocked reply retried with its key types, and so does a compaction after a 503', async () => {
        await withRig(async (rig) => {
            const path = `/api/v1/tabs/${String(TAB)}/needs/${String(rig.need())}/_/reply/`;
            const ask = keyed('blocked-once', { pane: String(PANE), text: 'after the block' });
            rig.flags.blocked = true;
            const refused = await rig.world.call('tcp', 'POST', path, ask);
            assert.deepEqual([refused.status, field(refused.json(), 'code')], [409, 409005]);
            rig.flags.blocked = false;
            const sent = await rig.world.call('tcp', 'POST', path, ask);
            assert.equal(sent.status, 202);
        });
        const world = await apiWorld({ commands: { compact: async () => lost() } });
        try {
            const compact = keyed('c503', { tab: String(TAB) });
            await world.call('tcp', 'POST', '/api/v1/compactions/', compact);
            await world.call('tcp', 'POST', '/api/v1/compactions/', compact);
            assert.equal(world.commands.callsOf('compact').length, 2);
        } finally {
            await world.close();
        }
    });
});
