import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apiWorld, type Listener } from '#test/support/api-world.ts';
import { HOLD_CAP_SECONDS, IDLE_TIMEOUT_SECONDS } from '#src/wire/api/index.ts';

const field = (value: unknown, key: string): unknown => (typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined);

test('GET /api/v1/events/?wait=28 stays open on both listeners until the wait ends', { timeout: 90_000 }, async () => {
    const world = await apiWorld();
    try {
        const held = (listener: Listener): Promise<{ readonly status: number; readonly body: unknown; readonly seconds: number }> => {
            const began = Date.now();
            return world.call(listener, 'GET', '/api/v1/events/?since=0&wait=28').then((reply) => ({ status: reply.status, body: reply.json(), seconds: (Date.now() - began) / 1000 }));
        };
        const answers = await Promise.all(world.listeners.map(held));
        assert.equal(answers.length, 2);
        for (const answer of answers) {
            assert.equal(answer.status, 200);
            assert.deepEqual(field(answer.body, 'results'), []);
            assert.equal(field(answer.body, 'isReset'), false);
            assert.ok(answer.seconds >= HOLD_CAP_SECONDS - 0.5, `answered after ${answer.seconds} s`);
            assert.ok(answer.seconds < IDLE_TIMEOUT_SECONDS + 5, `answered after ${answer.seconds} s`);
        }
        assert.equal(world.bus.waiting(), 0);
    } finally { await world.close(); }
});

test('a held request that the client drops leaves no waiter on the bus, on both listeners', { timeout: 30_000 }, async () => {
    const world = await apiWorld();
    try {
        for (const listener of world.listeners) {
            const gone = new AbortController();
            const held = world.call(listener, 'GET', '/api/v1/events/?since=0&wait=25', { signal: gone.signal });
            held.catch(() => undefined);
            for (let n = 0; n < 50 && world.bus.waiting() === 0; n += 1) { await new Promise((resolve) => setTimeout(resolve, 20)); }
            assert.equal(world.bus.waiting(), 1);
            gone.abort();
            for (let n = 0; n < 50 && world.bus.waiting() > 0; n += 1) { await new Promise((resolve) => setTimeout(resolve, 20)); }
            assert.equal(world.bus.waiting(), 0);
        }
    } finally { await world.close(); }
});
