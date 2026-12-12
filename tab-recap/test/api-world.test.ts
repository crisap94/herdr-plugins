import { test } from 'node:test';
import assert from 'node:assert/strict';
import { duration, must, parseNonEmptyText, parseText } from '@stateforge-labs/session-ledger';
import { unknown } from '@stateforge-labs/session-ledger';
import { answerOf, errorReply } from '#src/adapters/api/errors.ts';
import { ROUTE_GROUPS, servedFeatures } from '#src/adapters/api/routes/index.ts';
import type { GroupRoutes, RouteAnswer, RouteHandler } from '#src/adapters/api/routes/types.ts';
import type { CommandResult } from '#src/ports/daemon-commands.ts';
import { FEATURES, ROUTES, type Feature, type OperationId } from '#src/wire/api/index.ts';
import { FakeApi } from '#test/gui/support/fake-api.ts';
import { apiWorld } from '#test/support/api-world.ts';

const field = (value: unknown, key: string): unknown => (typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined);

const done: RouteAnswer = { kind: 'empty' };
const handler: RouteHandler = async () => done;

const covering = (group: Feature): GroupRoutes => ({
    group,
    legacy: [],
    handlers: Object.fromEntries(ROUTES.filter((row) => row.feature === group).map((row): [OperationId, RouteHandler] => [row.id, handler])),
});

test('apiWorld answers GET /v1/health on tcp and wires the fake commands into the context', async () => {
    const world = await apiWorld();
    try {
        assert.deepEqual(world.listeners, ['tcp', 'socket']);
        assert.ok(world.socket !== null);
        const reply = await world.call('tcp', 'GET', '/v1/health', { token: null });
        assert.equal(reply.status, 200);
        assert.equal(field(reply.json(), 'ok'), true);
        world.bus.publish('notice', null);
        assert.equal(world.bus.current(), 1);
        assert.equal((await world.call('tcp', 'GET', '/v1/index')).status, 200);
        assert.equal((await world.call('tcp', 'GET', '/v1/index', { token: 'wrong' })).status, 401);
        assert.equal((await world.call('socket', 'GET', '/v1/health')).status, 200);
    } finally { await world.close(); }
});

test('groups filtering hides the legacy routes of a group that is not named', async () => {
    const world = await apiWorld({ groups: ['health', 'settings'] });
    try {
        assert.equal((await world.call('tcp', 'GET', '/v1/health')).status, 200);
        const hidden = await world.call('tcp', 'GET', '/v1/index');
        assert.equal(hidden.status, 404);
        assert.equal(field(hidden.json(), 'error'), 'not-found');
        assert.equal((await world.call('tcp', 'POST', '/v1/tabs/tab-1/refresh')).status, 404);
    } finally { await world.close(); }
    const full = await apiWorld();
    try {
        assert.equal((await full.call('tcp', 'GET', '/v1/index')).status, 200);
    } finally { await full.close(); }
});

test('answerOf maps refused to its error word and unknown to unavailable', () => {
    const kept: RouteAnswer = { kind: 'json', status: 200, body: must(parseText('1')) };
    const ok: CommandResult<number, 'unknown-tab'> = { kind: 'ok', value: 1 };
    const refused: CommandResult<number, 'unknown-tab'> = { kind: 'refused', reason: 'unknown-tab', detail: must(parseText('tab-9')) };
    const lost: CommandResult<number, 'unknown-tab'> = unknown({ why: 'timeout', after: duration(5) });
    assert.deepEqual(answerOf(ok, () => kept), kept);
    assert.deepEqual(answerOf(refused, () => kept), { kind: 'error', word: 'unknown-tab', message: null, detail: 'tab-9' });
    assert.deepEqual(answerOf(lost, () => kept), { kind: 'error', word: 'unavailable', message: null, detail: null });
});

test('errorReply gives the status and the coded body of a word', () => {
    const reply = errorReply('unknown-tab', null, null);
    assert.equal(reply.status, 404);
    assert.equal(reply.body.code, 404002);
    assert.equal(reply.body.error, 'unknown-tab');
    assert.equal(errorReply('blocked', must(parseText('busy')), must(parseText('x'))).body.message, 'busy');
    assert.equal(errorReply('blocked', null, must(parseText('x'))).body.detail, 'x');
    const problems = new Map([[must(parseNonEmptyText('note')), [must(parseText('too long'))]]]);
    assert.deepEqual(errorReply('validation', null, problems).body.detail, { note: ['too long'] });
});

test('servedFeatures lists a group only when its handlers cover every row of the feature', () => {
    assert.deepEqual(servedFeatures(ROUTE_GROUPS), ['daemon', 'hosts', 'tabs', 'lease', 'columns', 'needs', 'compactions', 'handoffs', 'settings', 'events']);
    assert.deepEqual(servedFeatures([covering('lease'), covering('columns')]), ['lease', 'columns']);
    const partial: GroupRoutes = { group: 'tabs', legacy: [], handlers: { 'tabs.list': handler } };
    assert.deepEqual(servedFeatures([partial, covering('daemon')]), ['daemon']);
});

async function ask(api: FakeApi, method: string, path: string, headers: Record<string, string> = {}): Promise<{ status: number; text: string }> {
    const reply = await fetch(`http://127.0.0.1:${api.port}${path}`, { method, headers });
    return { status: reply.status, text: await reply.text() };
}

test('FakeApi in mode new answers /api/v1/ paths with X-Auth-Token and health with isOk and features', async () => {
    const api = await FakeApi.start({ mode: 'new' });
    try {
        const lane = { terminal: 'term', machine: 'other' };
        const local = { terminal: 'here' };
        api.tabs.set('tab-1', JSON.stringify({ lanes: [lane, local] }));
        const health = await ask(api, 'GET', '/api/v1/health/');
        assert.equal(health.status, 200);
        const body = JSON.parse(health.text);
        assert.equal(body.isOk, true);
        assert.deepEqual(body.features, [...FEATURES]);
        assert.equal((await ask(api, 'GET', '/api/v1/tabs/tab-1/')).status, 401);
        const doc = await ask(api, 'GET', '/api/v1/tabs/tab-1/', { 'x-auth-token': api.token });
        assert.deepEqual(JSON.parse(doc.text), { lanes: [lane, local] });
        assert.equal((await ask(api, 'GET', '/v1/tabs/tab-1', { 'x-auth-token': api.token })).status, 404);
        assert.equal((await ask(api, 'POST', '/api/v1/tabs/tab-1/_/refresh/', { 'x-auth-token': api.token })).status, 202);
    } finally { await api.stop(); }
});
