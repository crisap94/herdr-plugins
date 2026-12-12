import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { BodyOperation, RouteMatch } from '#src/wire/api/index.ts';
import { ROUTES, isBodyOperation, matchRoute, parseBody, pathOf } from '#src/wire/api/index.ts';

const detailOf = (operation: BodyOperation, raw: unknown): unknown => {
    const parsed = parseBody(operation, raw);
    return parsed.kind === 'invalid' ? parsed.detail : parsed.kind;
};

const GOOD: Readonly<Record<BodyOperation, readonly unknown[]>> = {
    'hosts.update': [{}, { isOn: false }, { socket: '/run/herdr.sock' }, { isOn: true, socket: '/run/herdr.sock' }],
    'needs.reply': [{ pane: 'p1', text: 'go on' }, { pane: 'p1', text: '' }],
    'compactions.create': [{ tab: 'w1:t1' }, { tab: 'w1:t1', pane: 'p1', note: 'keep the plan' }, { tab: 'w1:t1', note: '' }],
    'compactions.preview': [{ tab: 'w1:t1', pane: 'p1' }],
    'handoffs.create': [{ tab: 'w1:t1', from: 'p1', to: 'p2' }, { tab: 'w1:t1', from: 'p1', to: 'p2', note: 'n', isRefreshFirst: true, closed: { pane: 'p1', closedAt: 1700 } }],
    'handoffs.preview': [{ tab: 'w1:t1', from: 'p1' }, { tab: 'w1:t1', from: 'p1', to: 'p2', note: 'n', closed: { pane: 'p1', closedAt: 0 } }],
    'settings.update': [{}, { locale: 'es', harness: 'codex' }],
    'settings.openEditor': [{}, { tab: 'w1:t1' }],
};

describe('parseBody accepts each body of the contract and returns it untouched', () => {
    for (const [operation, bodies] of Object.entries(GOOD)) {
        test(operation, () => {
            for (const body of bodies) {
                assert.deepEqual(parseBody(operation as BodyOperation, body), { kind: 'ok', value: body });
            }
        });
    }
});

describe('parseBody answers the 400001 detail map', () => {
    test('a body that is no JSON object names the body', () => {
        for (const raw of [null, 'text', 7, true, [], [{ tab: 'x' }], undefined]) {
            assert.deepEqual(detailOf('compactions.create', raw), { body: ['must be a JSON object'] });
            assert.deepEqual(detailOf('settings.update', raw), { body: ['must be a JSON object'] });
        }
    });

    test('a missing required field is named with its message', () => {
        assert.deepEqual(detailOf('compactions.create', {}), { tab: ['is required'] });
        assert.deepEqual(detailOf('needs.reply', {}), { pane: ['is required'], text: ['is required'] });
        assert.deepEqual(detailOf('handoffs.create', { tab: 't' }), { from: ['is required'], to: ['is required'] });
        assert.deepEqual(detailOf('handoffs.preview', { tab: 't' }), { from: ['is required'] });
    });

    test('a field of the wrong type or an empty id is named with the reason', () => {
        assert.deepEqual(detailOf('compactions.create', { tab: 5, pane: '', note: 3 }), { tab: ['must be a string'], pane: ['must not be empty'], note: ['must be a string'] });
        assert.deepEqual(detailOf('hosts.update', { isOn: 'yes', socket: 1 }), { isOn: ['must be true or false'], socket: ['must be a string'] });
        assert.deepEqual(detailOf('needs.reply', { pane: 'p', text: null }), { text: ['must be a string'] });
        assert.deepEqual(detailOf('handoffs.create', { tab: 't', from: 'a', to: 'b', isRefreshFirst: 1 }), { isRefreshFirst: ['must be true or false'] });
        assert.deepEqual(detailOf('settings.openEditor', { tab: false }), { tab: ['must be a string'] });
    });

    test('a nested closed source names its fields with a dotted key', () => {
        const base = { tab: 't', from: 'a', to: 'b' };
        assert.deepEqual(detailOf('handoffs.create', { ...base, closed: {} }), { 'closed.pane': ['is required'], 'closed.closedAt': ['is required'] });
        assert.deepEqual(detailOf('handoffs.create', { ...base, closed: { pane: 'p', closedAt: 1.5 } }), { 'closed.closedAt': ['must be a whole number of milliseconds'] });
        assert.deepEqual(detailOf('handoffs.create', { ...base, closed: { pane: 'p', closedAt: -1 } }), { 'closed.closedAt': ['must be a whole number of milliseconds'] });
        assert.deepEqual(detailOf('handoffs.preview', { tab: 't', from: 'a', closed: 'p' }), { closed: ['must be a JSON object'] });
        assert.deepEqual(detailOf('handoffs.create', { ...base, closed: { pane: 'p', closedAt: 1, extra: 1 } }), { 'closed.extra': ['is not a field of this body'] });
    });

    test('every bad field is reported at once', () => {
        assert.deepEqual(detailOf('handoffs.create', { tab: 1, from: '', extra: true }), { tab: ['must be a string'], from: ['must not be empty'], to: ['is required'], extra: ['is not a field of this body'] });
    });

    test('a settings patch accepts any id and refuses a value that is no string', () => {
        assert.deepEqual(detailOf('settings.update', { locale: 'es', depth: 3, flag: true, nothing: null }), { depth: ['must be a string'], flag: ['must be a string'], nothing: ['must be a string'] });
    });
});

describe('parseBody closes the models that main.tsp closes and opens the patch map', () => {
    test('an unknown field is refused on every closed body', () => {
        for (const operation of Object.keys(GOOD) as BodyOperation[]) {
            if (operation === 'settings.update') {
                continue;
            }
            const first = GOOD[operation][0];
            assert.deepEqual(detailOf(operation, { ...(first as object), surprise: 1 }), { surprise: ['is not a field of this body'] }, operation);
        }
    });

    test('an inherited name is no field of a closed body', () => {
        for (const name of ['constructor', 'toString', 'hasOwnProperty']) {
            assert.deepEqual(detailOf('settings.openEditor', { [name]: 'x' }), { [name]: ['is not a field of this body'] });
        }
    });

    test('a settings patch takes any setting id, a prototype name among them, and keeps it as data', () => {
        const patch = JSON.parse('{"__proto__":"x","constructor":"y"}');
        const parsed = parseBody('settings.update', patch);
        assert.equal(parsed.kind, 'ok');
        assert.deepEqual(detailOf('settings.update', JSON.parse('{"__proto__":1}')), Object.fromEntries([['__proto__', ['must be a string']]]));
    });

    test('a settings patch takes any setting id', () => {
        assert.equal(parseBody('settings.update', { 'not-yet-known': 'x' }).kind, 'ok');
    });

    test('a body that carries a prototype-looking key is named, not trusted', () => {
        assert.deepEqual(detailOf('compactions.create', JSON.parse('{"tab":"t","__proto__":{"a":1}}')), Object.fromEntries([['__proto__', ['is not a field of this body']]]));
    });
});

describe('isBodyOperation names exactly the operations that take a body', () => {
    test('the eight body operations are the ones main.tsp gives a request body', () => {
        const withBody = ROUTES.filter((route) => isBodyOperation(route.id)).map((route) => route.id).toSorted();
        assert.deepEqual(withBody, Object.keys(GOOD).toSorted());
        assert.equal(isBodyOperation('tabs.get'), false);
    });
});

const SAMPLE: Readonly<Record<string, string>> = { tab: 'w1:t1', id: 'n-1', host: 'terminal' };
const matchedAs = (matched: RouteMatch): readonly unknown[] => (matched.kind === 'matched' ? [matched.route.id, matched.params] : [matched.kind]);
const concrete = (path: string): string => path.replace(/\{(\w+)\}/gu, (_match, name: string) => encodeURIComponent(SAMPLE[name] ?? ''));

describe('matchRoute', () => {
    test('there are 27 rows', () => {
        assert.equal(ROUTES.length, 27);
    });

    for (const route of ROUTES) {
        test(`${route.method} ${route.path} matches with and without the trailing slash`, () => {
            const expected = Object.fromEntries([...route.path.matchAll(/\{(\w+)\}/gu)].map((found) => [found[1], SAMPLE[found[1] ?? ''] ?? '']));
            const withSlash = concrete(route.path);
            for (const pathname of [withSlash, withSlash.slice(0, -1)]) {
                assert.deepEqual(matchedAs(matchRoute(route.method, pathname)), [route.id, expected], pathname);
            }
        });
    }

    test('no path of the table matches a row of another id with the same method', () => {
        for (const route of ROUTES) {
            const rivals = ROUTES.filter((other) => other.method === route.method && other.id !== route.id && matchedAs(matchRoute(other.method, concrete(route.path)))[0] === other.id);
            assert.deepEqual(rivals, [], route.id);
        }
    });

    test('a path with another method on it is method-not-allowed with the methods that exist', () => {
        assert.deepEqual(matchRoute('PUT', '/api/v1/tabs/w1:t1/lease/'), { kind: 'method-not-allowed', allowed: ['POST', 'DELETE'] });
        assert.deepEqual(matchRoute('DELETE', '/api/v1/settings'), { kind: 'method-not-allowed', allowed: ['GET', 'PATCH'] });
        assert.deepEqual(matchRoute('POST', '/api/v1/health/'), { kind: 'method-not-allowed', allowed: ['GET'] });
        assert.deepEqual(matchRoute('get', '/api/v1/health/'), { kind: 'method-not-allowed', allowed: ['GET'] });
    });

    test('a path that no row has is not-found', () => {
        for (const pathname of ['/', '/api/v1/', '/api/v1/nothing/', '/api/v2/health/', '/v1/health', '/api/v1/tabs//lease/', '/api/v1/tabs/a/b/lease/', '/api/v1/health//', 'api/v1/health/', '/api/v1/tabs/%E0%A4%A/lease/']) {
            assert.deepEqual(matchRoute('GET', pathname), { kind: 'not-found' }, pathname);
        }
    });

    test('a parameter is percent-decoded and a literal segment is not a parameter', () => {
        assert.deepEqual(matchedAs(matchRoute('GET', '/api/v1/tabs/w1%3At1/')), ['tabs.get', { tab: 'w1:t1' }]);
        assert.deepEqual(matchedAs(matchRoute('POST', '/api/v1/tabs/_/toggle-column/')), ['columns.toggleAll', {}]);
    });
});

describe('pathOf', () => {
    test('it fills the template, encodes each value and ends with a slash', () => {
        assert.deepEqual(pathOf('health'), { kind: 'path', path: '/api/v1/health/' });
        assert.deepEqual(pathOf('lease.hold', { tab: 'w1:t1' }), { kind: 'path', path: '/api/v1/tabs/w1%3At1/lease/' });
        assert.deepEqual(pathOf('needs.reply', { tab: 'a/b', id: '$&' }), { kind: 'path', path: '/api/v1/tabs/a%2Fb/needs/%24%26/_/reply/' });
    });

    test('a missing or empty parameter is named, never invented', () => {
        assert.deepEqual(pathOf('needs.answer', { tab: 't' }), { kind: 'missing', param: 'id' });
        assert.deepEqual(pathOf('tabs.get', { tab: '' }), { kind: 'missing', param: 'tab' });
    });

    test('every row builds a path that matchRoute reads back to the same row and parameters', () => {
        for (const route of ROUTES) {
            const names = [...route.path.matchAll(/\{(\w+)\}/gu)].map((found) => found[1] ?? '');
            const params = Object.fromEntries(names.map((name) => [name, `${name}:1/x y`]));
            const built = pathOf(route.id, params);
            assert.deepEqual(matchedAs(matchRoute(route.method, built.kind === 'path' ? built.path : '')), [route.id, params], route.id);
        }
    });
});
