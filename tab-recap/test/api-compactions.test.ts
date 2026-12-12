import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { instant, textOf } from '@stateforge-labs/session-ledger';
import { LOCAL_REQUESTER } from '#src/ports/ask-ledger.ts';
import { parseAskId } from '#src/recap/domain/compact-request.ts';
import { API_EXCHANGE, askIdOf } from '#src/daemon/commands/read-compaction.ts';
import { isUuid7 } from '#src/wire/api/index.ts';
import { PANE, SECOND, STARTED, TAB, workRig, type WorkOptions, type WorkRig } from '#test/support/work-rig.ts';
import type { Listener } from '#test/support/api-world.ts';

const LISTENERS: readonly Listener[] = ['tcp', 'socket'];
const byText = (left: unknown, right: unknown): number => String(left).localeCompare(String(right));
const field = (value: unknown, key: string): unknown => (typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined);
const listOf = (value: unknown, key: string): readonly unknown[] => { const found = field(value, key); return Array.isArray(found) ? found : []; };

const pause = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

async function withRig(options: WorkOptions, body: (rig: WorkRig) => Promise<void>): Promise<void> {
    const rig = await workRig(options);
    try { await body(rig); } finally { await rig.close(); }
}

describe('compactions.create and compactions.get', () => {
    for (const listener of LISTENERS) {
        test(`target all gives one compaction per lane, and each reads back by id on ${listener}`, async () => {
            await withRig({ target: { kind: 'all' } }, async (rig) => {
                const made = await rig.world.call(listener, 'POST', '/api/v1/compactions/', { body: { tab: String(TAB) } });
                assert.equal(made.status, 202);
                const results = listOf(made.json(), 'results');
                assert.deepEqual(results.map((each) => field(each, 'pane')).toSorted(byText), [String(PANE), String(SECOND)]);
                assert.equal(field(made.json(), 'isAskingNote'), false);
                for (const each of results) {
                    const id = String(field(each, 'id'));
                    assert.equal(isUuid7(id), true);
                    assert.equal(field(each, 'url'), `/api/v1/compactions/${id}/`);
                    const read = await rig.world.call(listener, 'GET', `/api/v1/compactions/${id}/`);
                    assert.equal(read.status, 200);
                    assert.deepEqual([field(read.json(), 'id'), field(read.json(), 'stage'), field(read.json(), 'origin')], [id, 'queued', 'operator']);
                }
                assert.equal(rig.runs.length, 2);
            });
        });

        test(`an unknown id answers 404005 on ${listener}, and so does text that is no UUID`, async () => {
            await withRig({}, async (rig) => {
                const unknown = await rig.world.call(listener, 'GET', '/api/v1/compactions/0193a000-0000-7000-8000-000000000001/');
                assert.deepEqual([unknown.status, field(unknown.json(), 'code')], [404, 404005]);
                const bad = await rig.world.call(listener, 'GET', '/api/v1/compactions/nope/');
                assert.deepEqual([bad.status, field(bad.json(), 'code')], [404, 404005]);
            });
        });
    }

    test('with the note setting on ask and no note, the answer says so and starts nothing', async () => {
        await withRig({ compactNote: 'ask' }, async (rig) => {
            const made = await rig.world.call('tcp', 'POST', '/api/v1/compactions/', { body: { tab: String(TAB) } });
            assert.equal(made.status, 202);
            assert.deepEqual([field(made.json(), 'isAskingNote'), listOf(made.json(), 'results').length], [true, 0]);
            assert.deepEqual([rig.noted, rig.runs], [[String(TAB)], []]);
        });
    });

    test('a lane of a kind with no compaction plan answers 409008 with the reason', async () => {
        await withRig({ agent: 'gemini' }, async (rig) => {
            const made = await rig.world.call('tcp', 'POST', '/api/v1/compactions/', { body: { tab: String(TAB), pane: String(PANE) } });
            assert.deepEqual([made.status, field(made.json(), 'code'), field(made.json(), 'error')], [409, 409008, 'unsupported']);
            assert.deepEqual(rig.runs, []);
        });
    });

    test('refusals: unknown tab, unknown pane, a note over 280 characters, a body with no tab', async () => {
        await withRig({}, async (rig) => {
            const code = async (body: object): Promise<unknown> => field((await rig.world.call('tcp', 'POST', '/api/v1/compactions/', { body })).json(), 'code');
            assert.equal(await code({ tab: 'w9:t9' }), 404002);
            assert.equal(await code({ tab: String(TAB), pane: 'w9:p9' }), 404003);
            assert.equal(await code({ tab: String(TAB), note: 'x'.repeat(281) }), 400003);
            assert.equal(await code({}), 400001);
        });
    });

    test('a compaction reads its row stage while it runs and compacted once its ask settles', async () => {
        await withRig({}, async (rig) => {
            const made = await rig.world.call('tcp', 'POST', '/api/v1/compactions/', { body: { tab: String(TAB), pane: String(PANE) } });
            const id = String(field(listOf(made.json(), 'results')[0], 'id'));
            const row = rig.begin(PANE, 'compacting');
            const running = await rig.world.call('tcp', 'GET', `/api/v1/compactions/${id}/`);
            assert.equal(field(running.json(), 'stage'), 'compacting');
            rig.finish(row, 'compacted');
            rig.release(0);
            await new Promise((resolve) => { setTimeout(resolve, 20); });
            const settled = await rig.world.call('tcp', 'GET', `/api/v1/compactions/${id}/`);
            assert.equal(field(settled.json(), 'stage'), 'compacted');
        });
    });

    test('after a restart, an unsettled compaction asked before the daemon started reads interrupted', async () => {
        const first = await workRig({});
        const made = await first.world.call('tcp', 'POST', '/api/v1/compactions/', { body: { tab: String(TAB), pane: String(PANE) } });
        const id = String(field(listOf(made.json(), 'results')[0], 'id'));
        const second = await workRig({ store: first.store, startedAt: instant(Number(STARTED) + 3_600_000) });
        try {
            const read = await second.world.call('tcp', 'GET', `/api/v1/compactions/${id}/`);
            assert.equal(read.status, 200);
            assert.equal(field(read.json(), 'stage'), 'interrupted');
        } finally {
            await second.close();
            await first.close();
        }
    });
});

const idOf = (made: { json(): unknown }, index = 0): string => String(field(listOf(made.json(), 'results')[index], 'id'));

describe('compaction ids and joined compactions', () => {
    test('the id travels as the run answer in a form no ask id parses, and the row is found by that answer', async () => {
        await withRig({}, async (rig) => {
            const made = await rig.world.call('tcp', 'POST', '/api/v1/compactions/', { body: { tab: String(TAB), pane: String(PANE) } });
            const answer = rig.runs[0]?.answer;
            assert.match(String(answer), /^api:[0-9a-f]{12}$/u);
            assert.equal(parseAskId(answer), null);
            const row = rig.begin(PANE, 'compacting');
            assert.equal(rig.store.compactions.answeredBy(textOf(String(answer)))?.id, row);
            assert.equal(String(answer).slice(4), idOf(made).replaceAll('-', '').slice(-12));
        });
    });

    test('two compactions on one pane each read their own row, also after the row is dismissed', async () => {
        await withRig({}, async (rig) => {
            const body = { tab: String(TAB), pane: String(PANE) };
            const first = idOf(await rig.world.call('tcp', 'POST', '/api/v1/compactions/', { body }));
            const one = rig.begin(PANE, 'compacting');
            rig.finish(one, 'failed');
            rig.release(0);
            await pause(20);
            const second = idOf(await rig.world.call('tcp', 'POST', '/api/v1/compactions/', { body }));
            rig.begin(PANE, 'compacting');
            const stageOf = async (id: string): Promise<unknown> => field((await rig.world.call('tcp', 'GET', `/api/v1/compactions/${id}/`)).json(), 'stage');
            assert.deepEqual([await stageOf(first), await stageOf(second)], ['failed', 'compacting']);
            rig.store.compactions.dismissTurn(TAB, PANE, instant(Number(STARTED) + 10));
            assert.equal(await stageOf(first), 'failed');
        });
    });

    test('a compaction that joined a running one settles from the shared row when it ends, before anyone reads it', async () => {
        await withRig({}, async (rig) => {
            const body = { tab: String(TAB), pane: String(PANE) };
            const first = idOf(await rig.world.call('tcp', 'POST', '/api/v1/compactions/', { body }));
            const shared = rig.begin(PANE, 'compacting');
            const second = idOf(await rig.world.call('tcp', 'POST', '/api/v1/compactions/', { body }));
            const joined = await rig.world.call('tcp', 'GET', `/api/v1/compactions/${second}/`);
            assert.equal(field(joined.json(), 'stage'), 'compacting');
            rig.finish(shared, 'compacted');
            rig.release(0);
            await pause(20);
            const key = askIdOf(textOf(second));
            assert.ok(key !== null);
            assert.deepEqual(rig.store.asks.lookup(API_EXCHANGE, LOCAL_REQUESTER, key)?.outcome, { kind: 'done' });
            rig.store.compactions.dismissTurn(TAB, PANE, instant(Number(STARTED) + 10));
            for (const id of [first, second]) {
                const read = await rig.world.call('tcp', 'GET', `/api/v1/compactions/${id}/`);
                assert.equal(field(read.json(), 'stage'), 'compacted');
            }
        });
    });

    test('a second create while the first still waits at its gate reads joined, then what the shared row ended as, never failed/no-target', async () => {
        await withRig({}, async (rig) => {
            const body = { tab: String(TAB), pane: String(PANE) };
            await rig.world.call('tcp', 'POST', '/api/v1/compactions/', { body });
            const second = idOf(await rig.world.call('tcp', 'POST', '/api/v1/compactions/', { body }));
            await pause(20);
            const waiting = await rig.world.call('tcp', 'GET', `/api/v1/compactions/${second}/`);
            assert.deepEqual([field(waiting.json(), 'stage'), field(waiting.json(), 'reason')], ['joined', null]);
            const shared = rig.begin(PANE, 'briefing');
            rig.finish(shared, 'compacted');
            rig.release(0);
            await pause(20);
            const read = await rig.world.call('tcp', 'GET', `/api/v1/compactions/${second}/`);
            assert.equal(field(read.json(), 'stage'), 'compacted');
        });
    });

    test('two creates that overlap before the flow claims the lane: the second is decided joined after the flow and reads the shared row, never failed/no-target', async () => {
        await withRig({}, async (rig) => {
            const body = { tab: String(TAB), pane: String(PANE) };
            rig.hold();
            const first = idOf(await rig.world.call('tcp', 'POST', '/api/v1/compactions/', { body }));
            const second = idOf(await rig.world.call('tcp', 'POST', '/api/v1/compactions/', { body }));
            rig.open();
            await pause(30);
            const waiting = await rig.world.call('tcp', 'GET', `/api/v1/compactions/${second}/`);
            assert.deepEqual([field(waiting.json(), 'stage'), field(waiting.json(), 'reason')], ['joined', null]);
            const shared = rig.begin(PANE, 'compacting');
            rig.finish(shared, 'compacted');
            rig.release(0);
            await pause(30);
            for (const id of [first, second]) {
                const read = await rig.world.call('tcp', 'GET', `/api/v1/compactions/${id}/`);
                assert.equal(field(read.json(), 'stage'), 'compacted');
            }
            assert.equal(rig.runs.length, 2);
        });
    });

    test('a create recorded as joined to a shared row, whose own run later begins a row, reads its own row first', async () => {
        await withRig({}, async (rig) => {
            const body = { tab: String(TAB), pane: String(PANE) };
            await rig.world.call('tcp', 'POST', '/api/v1/compactions/', { body });
            const shared = rig.begin(PANE, 'compacting');
            const second = idOf(await rig.world.call('tcp', 'POST', '/api/v1/compactions/', { body }));
            const own = rig.begin(PANE, 'compacting');
            rig.finish(shared, 'compacted');
            rig.finish(own, 'failed');
            const read = await rig.world.call('tcp', 'GET', `/api/v1/compactions/${second}/`);
            assert.equal(field(read.json(), 'stage'), 'failed');
        });
    });

    test('the legacy /v1 compact alias keeps answering 202 for a lane with no compaction plan, and the flow still runs to show its toast', async () => {
        await withRig({ agent: 'gemini' }, async (rig) => {
            writeFileSync(join(rig.world.dir, 'index.json'), JSON.stringify({ version: 1, tabs: [{ tab: String(TAB), name: 'one', status: 'idle', at: 5, lanes: [] }] }));
            const legacy = await rig.world.call('tcp', 'POST', `/v1/tabs/${String(TAB)}/compact?pane=${String(PANE)}`);
            assert.deepEqual([legacy.status, legacy.text], [202, '{"queued":true}']);
            assert.equal(rig.runs.length, 1);
            const made = await rig.world.call('tcp', 'POST', '/api/v1/compactions/', { body: { tab: String(TAB), pane: String(PANE) } });
            assert.deepEqual([made.status, field(made.json(), 'code')], [409, 409008]);
            assert.equal(rig.runs.length, 1);
        });
    });

    test('an id that only shares the tail of a made compaction id is unknown', async () => {
        await withRig({}, async (rig) => {
            const made = idOf(await rig.world.call('tcp', 'POST', '/api/v1/compactions/', { body: { tab: String(TAB), pane: String(PANE) } }));
            const [, , , tail, last] = made.split('-');
            const read = await rig.world.call('tcp', 'GET', `/api/v1/compactions/00000000-0000-7000-${tail}-${last}/`);
            assert.deepEqual([read.status, field(read.json(), 'code')], [404, 404005]);
        });
    });

    test('a joined compaction asked before a restart reads what its shared row ended as', async () => {
        const first = await workRig({});
        const body = { tab: String(TAB), pane: String(PANE) };
        await first.world.call('tcp', 'POST', '/api/v1/compactions/', { body });
        const shared = first.begin(PANE, 'compacting');
        const second = idOf(await first.world.call('tcp', 'POST', '/api/v1/compactions/', { body }));
        first.finish(shared, 'compacted');
        const again = await workRig({ store: first.store, startedAt: instant(Number(STARTED) + 3_600_000) });
        try {
            const read = await again.world.call('tcp', 'GET', `/api/v1/compactions/${second}/`);
            assert.equal(field(read.json(), 'stage'), 'compacted');
        } finally {
            await again.close();
            await first.close();
        }
    });
});

describe('compactions.preview', () => {
    test('answers the guidance text with the limits, and 400001 when the pane is missing', async () => {
        await withRig({}, async (rig) => {
            const shown = await rig.world.call('tcp', 'POST', '/api/v1/compactions/_/preview/', { body: { tab: String(TAB), pane: String(PANE), note: 'keep the schema' } });
            assert.equal(shown.status, 200);
            assert.deepEqual([field(shown.json(), 'limit'), field(shown.json(), 'noteLimit'), field(shown.json(), 'laneKind'), field(shown.json(), 'pane')], [3000, 280, 'claude', String(PANE)]);
            assert.equal(typeof field(shown.json(), 'text'), 'string');
            const missing = await rig.world.call('tcp', 'POST', '/api/v1/compactions/_/preview/', { body: { tab: String(TAB) } });
            assert.deepEqual([missing.status, field(missing.json(), 'code')], [400, 400001]);
            assert.deepEqual(rig.runs, []);
        });
    });
});
