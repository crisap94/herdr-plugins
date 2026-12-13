import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { duration, instant, must, parseNonEmptyText } from '@stateforge-labs/session-ledger';
import { NO } from '#src/recap/domain/gui-tab-parts.ts';
import { exitCodeOf } from '#src/recap/domain/handoff-outcome.ts';
import { parseHandoffOutcome } from '#src/recap/domain/handoff-outcome.ts';
import { isUuid7 } from '#src/wire/api/index.ts';
import { agentKind } from '#test/support/ids.ts';
import { PANE, SECOND, STARTED, TAB, workRig, type WorkOptions, type WorkRig } from '#test/support/work-rig.ts';
import type { Listener } from '#test/support/api-world.ts';

const LISTENERS: readonly Listener[] = ['tcp', 'socket'];
const field = (value: unknown, key: string): unknown => (typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined);
const listOf = (value: unknown, key: string): readonly unknown[] => { const found = field(value, key); return Array.isArray(found) ? found : []; };
const BODY = { tab: String(TAB), from: String(PANE), to: String(SECOND) };

async function withRig(options: WorkOptions, body: (rig: WorkRig) => Promise<void>): Promise<void> {
    const rig = await workRig(options);
    try { await body(rig); } finally { await rig.close(); }
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

describe('handoffs.create and handoffs.get', () => {
    for (const listener of LISTENERS) {
        test(`create answers 202 with a UUIDv7 id and the taken state, and get reads it back on ${listener}`, async () => {
            await withRig({}, async (rig) => {
                const made = await rig.world.call(listener, 'POST', '/api/v1/handoffs/', { body: { ...BODY, note: 'go on', isRefreshFirst: true } });
                assert.equal(made.status, 202);
                const id = String(field(made.json(), 'id'));
                assert.equal(isUuid7(id), true);
                assert.deepEqual([field(made.json(), 'url'), field(made.json(), 'state'), field(made.json(), 'tab'), field(made.json(), 'from'), field(made.json(), 'to')], [`/api/v1/handoffs/${id}/`, 'taken', String(TAB), String(PANE), String(SECOND)]);
                assert.deepEqual(rig.taken.map((row) => [row.tab, row.pane, row.toPane, row.refresh, row.note]), [[TAB, PANE, SECOND, 'refresh-first', 'go on']]);
                const read = await rig.world.call(listener, 'GET', `/api/v1/handoffs/${id}/`);
                assert.deepEqual([read.status, field(read.json(), 'state'), field(read.json(), 'outcome')], [200, 'taken', null]);
            });
        });
    }

    test('an unknown id and text that is no UUID answer 404006', async () => {
        await withRig({}, async (rig) => {
            const unknown = await rig.world.call('tcp', 'GET', '/api/v1/handoffs/0193a000-0000-7000-8000-000000000001/');
            assert.deepEqual([unknown.status, field(unknown.json(), 'code')], [404, 404006]);
            const bad = await rig.world.call('tcp', 'GET', '/api/v1/handoffs/nope/');
            assert.deepEqual([bad.status, field(bad.json(), 'code')], [404, 404006]);
        });
    });

    test('refusals: unknown tab, unknown pane, a note over 280 characters, the same source and target, a body with no target', async () => {
        await withRig({}, async (rig) => {
            const code = async (body: object): Promise<unknown> => field((await rig.world.call('tcp', 'POST', '/api/v1/handoffs/', { body })).json(), 'code');
            assert.equal(await code({ ...BODY, tab: 'w9:t9', from: 'w9:p9' }), 404002);
            assert.equal(await code({ ...BODY, to: 'w9:p9' }), 409006);
            assert.equal(await code({ ...BODY, note: 'x'.repeat(281) }), 400003);
            assert.equal(await code({ ...BODY, to: String(PANE) }), 409006);
            assert.equal(await code({ tab: String(TAB), from: String(PANE) }), 400001);
            assert.deepEqual(rig.taken, []);
        });
    });

    test('a target of a kind with no handoff plan answers 409008', async () => {
        await withRig({ agent: 'gemini' }, async (rig) => {
            const made = await rig.world.call('tcp', 'POST', '/api/v1/handoffs/', { body: BODY });
            assert.deepEqual([made.status, field(made.json(), 'code'), field(made.json(), 'error')], [409, 409008, 'unsupported']);
        });
    });

    test('wait answers at once on a state change, and the answered view carries the outcome and text', async () => {
        await withRig({}, async (rig) => {
            const made = await rig.world.call('tcp', 'POST', '/api/v1/handoffs/', { body: BODY });
            const id = String(field(made.json(), 'id'));
            const row = rig.taken[0];
            assert.ok(row !== undefined);
            const waiting = rig.world.call('tcp', 'GET', `/api/v1/handoffs/${id}/?wait=10`);
            await pause(50);
            rig.answer(row.id, { kind: 'delivered' });
            rig.release(0);
            const read = await waiting;
            assert.equal(read.status, 200);
            assert.deepEqual([field(read.json(), 'state'), field(read.json(), 'outcome'), field(read.json(), 'reason')], ['answered', 'delivered', null]);
            assert.equal(typeof field(read.json(), 'text'), 'string');
        });
    });

    test('a delivered handoff keeps reading answered and delivered after the answer row is pruned', async () => {
        await withRig({}, async (rig) => {
            const made = await rig.world.call('tcp', 'POST', '/api/v1/handoffs/', { body: BODY });
            const id = String(field(made.json(), 'id'));
            const row = rig.taken[0];
            assert.ok(row !== undefined);
            rig.answer(row.id, { kind: 'delivered' });
            rig.release(0);
            await pause(20);
            const before = await rig.world.call('tcp', 'GET', `/api/v1/handoffs/${id}/`);
            rig.store.handoffs.prune(instant(Number(STARTED) + 7_200_000));
            const after = await rig.world.call('tcp', 'GET', `/api/v1/handoffs/${id}/`);
            assert.deepEqual([before.status, field(before.json(), 'state'), field(before.json(), 'outcome')], [200, 'answered', 'delivered']);
            assert.deepEqual([after.status, field(after.json(), 'state'), field(after.json(), 'outcome'), field(after.json(), 'reason'), field(after.json(), 'text')], [200, 'answered', 'delivered', null, field(before.json(), 'text')]);
        });
    });

    test('an id that only shares the tail of a made handoff id is unknown', async () => {
        await withRig({}, async (rig) => {
            const made = await rig.world.call('tcp', 'POST', '/api/v1/handoffs/', { body: BODY });
            const [, , , tail, last] = String(field(made.json(), 'id')).split('-');
            const read = await rig.world.call('tcp', 'GET', `/api/v1/handoffs/00000000-0000-7000-${tail}-${last}/`);
            assert.deepEqual([read.status, field(read.json(), 'code')], [404, 404006]);
        });
    });

    test('wait answers the current view on timeout, and a bad wait answers 400001', async () => {
        await withRig({}, async (rig) => {
            const made = await rig.world.call('tcp', 'POST', '/api/v1/handoffs/', { body: BODY });
            const id = String(field(made.json(), 'id'));
            const began = Date.now();
            const read = await rig.world.call('tcp', 'GET', `/api/v1/handoffs/${id}/?wait=1`);
            assert.equal(field(read.json(), 'state'), 'taken');
            assert.ok(Date.now() - began >= 900);
            const bad = await rig.world.call('tcp', 'GET', `/api/v1/handoffs/${id}/?wait=soon`);
            assert.deepEqual([bad.status, field(bad.json(), 'code')], [400, 400001]);
        });
    });

    test('the wait releases when the client goes away', async () => {
        await withRig({}, async (rig) => {
            const made = await rig.world.call('tcp', 'POST', '/api/v1/handoffs/', { body: BODY });
            const row = rig.taken[0];
            assert.ok(row !== undefined && made.status === 202);
            const gone = new AbortController();
            const began = Date.now();
            const waiting = rig.port.handoffById(row.id, duration(20_000), gone.signal);
            await pause(30);
            gone.abort();
            const answered = await waiting;
            assert.equal(answered.kind, 'ok');
            assert.ok(Date.now() - began < 5_000);
        });
    });

    test('after a restart, an unanswered handoff reads interrupted, and the exit codes of exitCodeOf are unchanged through the shapes', async () => {
        const first = await workRig({});
        const made = await first.world.call('tcp', 'POST', '/api/v1/handoffs/', { body: BODY });
        const id = String(field(made.json(), 'id'));
        const second = await workRig({ store: first.store, startedAt: instant(Number(STARTED) + 3_600_000) });
        try {
            const read = await second.world.call('tcp', 'GET', `/api/v1/handoffs/${id}/`);
            assert.deepEqual([read.status, field(read.json(), 'state'), field(read.json(), 'outcome'), field(read.json(), 'reason')], [200, 'interrupted', 'failed', 'interrupted']);
            const parsed = parseHandoffOutcome(field(read.json(), 'outcome'), field(read.json(), 'reason'));
            assert.equal(parsed.kind === 'ok' && exitCodeOf(parsed.value), 1);
            const delivered = parseHandoffOutcome('delivered', null);
            const refused = parseHandoffOutcome('refused', 'lane-busy');
            assert.deepEqual([delivered.kind === 'ok' && exitCodeOf(delivered.value), refused.kind === 'ok' && exitCodeOf(refused.value)], [0, 1]);
        } finally {
            await second.close();
            await first.close();
        }
    });
});

describe('DaemonBus.close', () => {
    test('releases every pending waitFor with NO', async () => {
        await withRig({}, async (rig) => {
            const gone = new AbortController();
            const waiting = [rig.bus.waitFor('handoff', must(parseNonEmptyText('one')), duration(20_000), gone.signal), rig.bus.waitFor('compaction', must(parseNonEmptyText('two')), duration(20_000), gone.signal)];
            await pause(20);
            rig.bus.close();
            assert.deepEqual(await Promise.all(waiting), [NO, NO]);
        });
    });
});

describe('handoffs.closedLanes', () => {
    test('lists the closed lanes of a tab, an empty list for a known tab, and 404002 for an unknown one', async () => {
        await withRig({}, async (rig) => {
            const empty = await rig.world.call('tcp', 'GET', `/api/v1/tabs/${String(TAB)}/closed-lanes/`);
            assert.deepEqual([empty.status, listOf(empty.json(), 'results')], [200, []]);
            rig.store.closedLanes.record({ tab: TAB, pane: SECOND, agent: agentKind('claude'), since: null, cwd: null, closedAt: instant(Number(STARTED) - 900_000) });
            const listed = await rig.world.call('socket', 'GET', `/api/v1/tabs/${String(TAB)}/closed-lanes/`);
            assert.deepEqual(listOf(listed.json(), 'results'), [{ pane: String(SECOND), tab: String(TAB), closedAt: Number(STARTED) - 900_000 }]);
            const unknown = await rig.world.call('tcp', 'GET', '/api/v1/tabs/w9:t9/closed-lanes/');
            assert.deepEqual([unknown.status, field(unknown.json(), 'code')], [404, 404002]);
        });
    });
});

describe('handoffs.preview', () => {
    test('refusals: unknown tab, a note over 280 characters, an unknown pane, a body with no source', async () => {
        await withRig({}, async (rig) => {
            const code = async (body: object): Promise<unknown> => field((await rig.world.call('tcp', 'POST', '/api/v1/handoffs/_/preview/', { body })).json(), 'code');
            assert.equal(await code({ tab: 'w9:t9', from: 'w9:p9' }), 404002);
            assert.equal(await code({ tab: String(TAB), from: String(PANE), note: 'x'.repeat(281) }), 400003);
            assert.equal(await code({ tab: String(TAB), from: 'w9:p9' }), 404003);
            assert.equal(await code({ tab: String(TAB) }), 400001);
        });
    });

    test('a preview with a note carries the note and starts nothing', async () => {
        await withRig({}, async (rig) => {
            const noted = await rig.world.call('tcp', 'POST', '/api/v1/handoffs/_/preview/', { body: { tab: String(TAB), from: String(PANE), to: String(SECOND), note: 'mind the schema' } });
            assert.equal(noted.status, 200);
            assert.match(String(field(noted.json(), 'text')), /Note: mind the schema/u);
            assert.deepEqual([field(noted.json(), 'tab'), field(noted.json(), 'from'), field(noted.json(), 'to')], [String(TAB), String(PANE), String(SECOND)]);
            assert.deepEqual(rig.taken, []);
        });
    });

    test('a preview of a closed lane skips the live pane check and answers 503003 when the lane has no source', async () => {
        await withRig({}, async (rig) => {
            const closedAt = Number(STARTED) - 900_000;
            const live = await rig.world.call('tcp', 'POST', '/api/v1/handoffs/_/preview/', { body: { tab: String(TAB), from: 'w1:p9' } });
            assert.deepEqual([live.status, field(live.json(), 'code')], [404, 404003]);
            const closed = await rig.world.call('tcp', 'POST', '/api/v1/handoffs/_/preview/', { body: { tab: String(TAB), from: 'w1:p9', closed: { pane: 'w1:p9', closedAt } } });
            assert.deepEqual([closed.status, field(closed.json(), 'code')], [503, 503003]);
            assert.deepEqual(rig.taken, []);
        });
    });
});
