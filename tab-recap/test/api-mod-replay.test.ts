import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LONG_POLL, ROUTE } from 'herdr-desktop-mods/tab-recap/contract';
import { must, parseCount, textOf } from '@stateforge-labs/session-ledger';
import { add, PANE, seedRun, startWorld, TAB, type World } from '#test/desktop-engine-world.ts';
import { storeRead } from '#test/db/support.ts';
import { apiWorld, type Listener } from '#test/support/api-world.ts';
import { TASK } from '#test/desktop-engine-world.ts';

const tabPath = (tab: string): string => `${ROUTE.tabs}${encodeURIComponent(tab)}`;
const query = (fields: Readonly<Record<string, string>>): string => Object.entries(fields).filter(([, value]) => value !== '').map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('&');
interface Answer {
    readonly status: number;
    readonly body: unknown;
}

async function api(world: World, method: string, path: string, token: string | null = world.token): Promise<Answer> {
    const reply = await fetch(`http://127.0.0.1:${world.port}${path}`, { method, headers: token === null ? {} : { authorization: `Bearer ${token}` } });
    const text = await reply.text();
    return { status: reply.status, body: text === '' ? null : JSON.parse(text) };
}

const field = (value: unknown, key: string): unknown => (typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined);

test('every call the mod makes, query forms included, passes on the /v1 aliases of the engine routes', async () => {
    const world: World = await startWorld();
    try {
        seedRun(world, Date.now() - 60_000, [add('needs', 'Which database do we use?'), add('now', 'Wiring the form')]);
        const need = storeRead(world.store.ledger.allOf(TASK)).find((fact) => fact.text === 'Which database do we use?')?.id ?? '';
        const health = await api(world, 'GET', ROUTE.health, null);
        const found = JSON.parse(readFileSync(join(world.root, 'desktop', 'gui', 'api.json'), 'utf8'));
        assert.deepEqual([health.status, field(health.body, 'pid'), field(health.body, 'startedAt'), field(health.body, 'ok')], [200, found.pid, found.startedAt, true]);
        assert.equal((await api(world, 'GET', ROUTE.index)).status, 200);
        assert.equal((await api(world, 'GET', tabPath(TAB))).status, 200);
        const polled = await api(world, 'GET', `${ROUTE.events}?since=999999&wait=${LONG_POLL.wait}`);
        assert.deepEqual([polled.status, field(polled.body, 'reset')], [200, true]);
        assert.equal((await api(world, 'GET', `${ROUTE.events}?since=0&wait=0`)).status, 200);
        assert.equal((await api(world, 'PUT', `${tabPath(TAB)}${ROUTE.open}`)).status, 204);
        assert.equal((await api(world, 'DELETE', `${tabPath(TAB)}${ROUTE.open}`)).status, 204);
        assert.equal((await api(world, 'POST', `${tabPath(TAB)}${ROUTE.refresh}`)).status, 202);
        const compact = await api(world, 'GET', `${tabPath(TAB)}${ROUTE.compact}?${query({ pane: PANE, note: 'keep the schema' })}`);
        assert.deepEqual([compact.status, field(compact.body, 'kind')], [200, 'guidance']);
        assert.equal((await api(world, 'GET', `${tabPath(TAB)}${ROUTE.compact}?${query({ pane: PANE })}`)).status, 200);
        const handoff = await api(world, 'GET', `${tabPath(TAB)}${ROUTE.handoff}?${query({ from: PANE })}`);
        assert.deepEqual([handoff.status, field(handoff.body, 'kind')], [200, 'handoff']);
        const queued = await api(world, 'POST', `${tabPath(TAB)}${ROUTE.compactRun}?${query({ pane: PANE, note: 'now' })}`);
        assert.deepEqual([queued.status, queued.body], [202, { queued: true }]);
        const empty = await api(world, 'POST', `${tabPath(TAB)}${ROUTE.needs}${encodeURIComponent(need)}${ROUTE.reply}?${query({ pane: PANE })}&text=`);
        assert.deepEqual([empty.status, empty.body], [400, { error: 'empty-reply' }]);
        const answered = await api(world, 'POST', `${tabPath(TAB)}${ROUTE.needs}${encodeURIComponent(need)}${ROUTE.answer}`);
        assert.deepEqual([answered.status, answered.body], [200, { answered: true, id: need }]);
    } finally { world.close(); }
});

const SETTINGS = textOf('{"settings":[],"effectiveLocale":"en"}');

test('the settings calls of the mod pass on the /v1 alias on both listeners', async () => {
    const world = await apiWorld({ context: { settings: { read: () => SETTINGS, save: () => ({ body: SETTINGS, rejected: must(parseCount(0)) }) } } });
    try {
        writeFileSync(join(world.dir, 'index.json'), '{"version":1,"tabs":[{"tab":"w1:t1"}]}');
        writeFileSync(join(world.dir, `${encodeURIComponent('w1:t1')}.json`), '{}');
        for (const listener of world.listeners satisfies readonly Listener[]) {
            const token = listener === 'tcp' ? world.tcp.token : null;
            const options = token === null ? {} : { token };
            assert.equal((await world.call(listener, 'GET', ROUTE.settings, options)).status, 200);
            assert.equal((await world.call(listener, 'PUT', ROUTE.settings, { ...options, body: { set: { TAB_RECAP_LANGUAGE: 'es' } } })).status, 200);
            assert.equal((await world.call(listener, 'GET', tabPath('w1:t1'), options)).status, 200);
            assert.equal((await world.call(listener, 'PUT', `${tabPath('w1:t1')}${ROUTE.open}`, { ...options, body: {} })).status, 204);
            assert.equal((await world.call(listener, 'POST', `${tabPath('w1:t1')}${ROUTE.refresh}`, { ...options, body: {} })).status, 202);
        }
    } finally { await world.close(); }
});
