import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeApi } from './support/fake-api.ts';
import { fleet } from './support/fixture.ts';
import { reset } from './support/herdr.ts';
import { loadGui, storage } from './support/register.ts';

interface Reply {
    readonly status: number;
    readonly ok: boolean;
}

interface Client {
    api: {
        forget(): void;
        get(path: string): Promise<Reply | null>;
        post(path: string): Promise<Reply | null>;
        put(path: string): Promise<Reply | null>;
        del(path: string): Promise<Reply | null>;
    };
}

const client = await loadGui<Client>('api.js');
const TAB = '/v1/tabs/w1%3At1';
const ANSWER = `${TAB}/needs/n1/answer`;
const OPEN = `${TAB}/open`;
let served: FakeApi[] = [];

async function serve(): Promise<FakeApi> {
    const api = await FakeApi.start();
    served.push(api);
    api.tabs.set('w1:t1', '{}');
    api.advertise();
    return api;
}

const sent = (api: FakeApi, method: string, path: string): number => api.calls.filter((call) => call.method === method && call.path === path).length;

beforeEach(() => { reset(); storage.map.clear(); client.api.forget(); fleet(); served = []; });
afterEach(async () => { await Promise.all(served.map((api) => api.stop())); });

test('a GET that loses its connection once is read again and answers', async () => {
    const api = await serve();
    api.dropNext = 1;
    const reply = await client.api.get(TAB);
    assert.equal(reply?.ok, true);
    assert.equal(sent(api, 'GET', TAB), 2);
});

test('a GET that loses its connection twice gives up with nothing', async () => {
    const api = await serve();
    api.dropNext = 10;
    assert.equal(await client.api.get(TAB), null);
    assert.ok(sent(api, 'GET', TAB) >= 2);
});

test('a PUT and a DELETE that lose their connection once are sent again', async () => {
    const api = await serve();
    api.dropNext = 1;
    assert.equal((await client.api.put(OPEN))?.ok, true);
    assert.equal(sent(api, 'PUT', OPEN), 2);
    api.dropNext = 1;
    assert.equal((await client.api.del(OPEN))?.ok, true);
    assert.equal(sent(api, 'DELETE', OPEN), 2);
});

test('a POST that loses its connection is never sent again', async () => {
    const api = await serve();
    api.dropNext = 1;
    assert.equal(await client.api.post(ANSWER), null);
    assert.equal(sent(api, 'POST', ANSWER), 1);
    assert.deepEqual(api.answered, []);
});

test('a POST processed by the daemon whose reply is lost is sent once, not twice', async () => {
    const api = await serve();
    api.dropAfterAnswer = true;
    assert.equal(await client.api.post(ANSWER), null);
    assert.equal(sent(api, 'POST', ANSWER), 1);
    assert.equal(api.answered.length, 1);
});

test('a POST refused with 401 was not processed, so it is sent once more and lands', async () => {
    const api = await serve();
    api.unauthorizedNext = 1;
    const reply = await client.api.post(ANSWER);
    assert.equal(reply?.ok, true);
    assert.equal(sent(api, 'POST', ANSWER), 2);
    assert.equal(api.answered.length, 1);
});

test('a POST refused with 401 twice stops after the one retry', async () => {
    const api = await serve();
    api.unauthorizedNext = 2;
    assert.equal(await client.api.post(ANSWER), null);
    assert.equal(sent(api, 'POST', ANSWER), 2);
    assert.deepEqual(api.answered, []);
});

async function withTimeouts(body: (asked: number[]) => Promise<void>, abortAll: boolean): Promise<void> {
    const asked: number[] = [];
    const original = Object.getOwnPropertyDescriptor(AbortSignal, 'timeout');
    const realFetch = globalThis.fetch;
    AbortSignal.timeout = (ms: number): AbortSignal => {
        asked.push(ms);
        const one = new AbortController();
        if (abortAll) { setImmediate(() => { one.abort(); }); }
        return one.signal;
    };
    if (abortAll) {
        globalThis.fetch = ((_url: string, init?: { signal?: AbortSignal }): Promise<Response> => new Promise((_ok, fail) => { init?.signal?.addEventListener('abort', () => { fail(new Error('aborted')); }); })) as typeof fetch;
    }
    try {
        await body(asked);
    } finally {
        if (original) { Object.defineProperty(AbortSignal, 'timeout', original); }
        globalThis.fetch = realFetch;
    }
}

test('a daemon that never answers the health check runs out of time and counts as unreachable', async () => {
    await serve();
    await withTimeouts(async (asked) => {
        assert.equal(await client.api.get(TAB), null);
        assert.deepEqual(asked, [2000, 2000, 2000, 2000]);
    }, true);
});

test('a call gets ten seconds and the long poll gets its wait plus five seconds', async () => {
    await serve();
    await withTimeouts(async (asked) => {
        assert.equal((await client.api.get(TAB))?.ok, true);
        void client.api.get('/v1/events?since=0&wait=25');
        await new Promise<void>((done) => { setTimeout(done, 100); });
        assert.ok(asked.includes(10_000));
        assert.ok(asked.includes(30_000));
    }, false);
});
