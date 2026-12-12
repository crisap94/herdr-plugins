import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { instant } from '@stateforge-labs/session-ledger';
import { tabId } from '#test/support/ids.ts';
import { call, publishIndex, startRig } from '#test/desktop-api-support.ts';

const errorOf = (text: string): unknown => JSON.parse(text).error;

test('a request needs the token in the X-Auth-Token header', async () => {
    const rig = await startRig();
    try {
        for (const token of [null, 'wrong', `${rig.token}0`]) {
            const reply = await call(rig, 'GET', '/api/v1/tabs/', { token });
            assert.equal(reply.status, 401);
            assert.equal(errorOf(reply.text), 'unauthorized');
        }
        assert.equal((await call(rig, 'GET', '/api/v1/tabs/')).status, 200);
    } finally { rig.api.close(); }
});

test('the Host header must be this server, and no CORS header is ever sent', async () => {
    const rig = await startRig();
    try {
        const bad = await call(rig, 'GET', '/api/v1/health/', { host: 'evil.example:80' });
        assert.equal(bad.status, 403);
        assert.equal(errorOf(bad.text), 'bad-host');
        assert.equal((await call(rig, 'GET', '/api/v1/health/', { host: `localhost:${rig.port}` })).status, 200);
        const ok = await call(rig, 'GET', '/api/v1/health/');
        for (const reply of [bad, ok]) {
            assert.deepEqual(Object.keys(reply.headers).filter((name) => name.startsWith('access-control')), []);
        }
    } finally { rig.api.close(); }
});

test('a body over 64 KiB is refused with 413', async () => {
    const rig = await startRig();
    try {
        publishIndex(rig, ['t1']);
        const reply = await call(rig, 'POST', '/api/v1/tabs/t1/_/refresh/', { body: 'x'.repeat(65_537) });
        assert.equal(reply.status, 413);
        assert.equal(errorOf(reply.text), 'payload-too-large');
    } finally { rig.api.close(); }
});

test('an unknown route is 404 and a wrong method is 405', async () => {
    const rig = await startRig();
    try {
        const missing = await call(rig, 'GET', '/api/v1/nothing/');
        assert.equal(missing.status, 404);
        assert.equal(errorOf(missing.text), 'not-found');
        assert.equal((await call(rig, 'POST', '/api/v1/health/')).status, 405);
        assert.equal((await call(rig, 'GET', '/api/v1/events/?since=abc')).status, 400);
    } finally { rig.api.close(); }
});

test('every /v1 path of the old surface answers 404 not-found, with or without a token, whatever the method', async () => {
    const rig = await startRig();
    try {
        publishIndex(rig, ['t1']);
        const paths: readonly (readonly [string, string])[] = [
            ['GET', '/v1/health'], ['GET', '/v1/index'], ['GET', '/v1/events?since=0&wait=0'], ['GET', '/v1/tabs/t1'],
            ['POST', '/v1/tabs/t1/refresh'], ['PUT', '/v1/tabs/t1/open'], ['DELETE', '/v1/tabs/t1/open'], ['GET', '/v1/settings'], ['PUT', '/v1/settings'],
            ['GET', '/v1/tabs/t1/compact-message'], ['POST', '/v1/tabs/t1/compact'],
        ];
        for (const [method, path] of paths) {
            for (const token of [rig.token, null]) {
                const reply = await call(rig, method, path, { token });
                assert.equal(reply.status, 404, `${method} ${path}`);
                assert.equal(errorOf(reply.text), 'not-found');
            }
        }
        assert.equal(rig.leases.held(tabId('t1'), instant(rig.clock.at)), 'no');
    } finally { rig.api.close(); }
});

test('a Bearer token no longer opens anything', async () => {
    const rig = await startRig();
    try {
        const reply = await call(rig, 'GET', '/api/v1/tabs/', { token: null, headers: { authorization: `Bearer ${rig.token}` } });
        assert.equal(reply.status, 401);
    } finally { rig.api.close(); }
});

test('a lease holds 60 s, the clock expires it, and DELETE drops it', async () => {
    const rig = await startRig();
    try {
        publishIndex(rig, ['t1']);
        const tab = tabId('t1');
        assert.equal((await call(rig, 'POST', '/api/v1/tabs/t1/lease/')).status, 200);
        rig.clock.at += 59_000;
        assert.equal(rig.leases.held(tab, instant(rig.clock.at)), 'yes');
        await call(rig, 'POST', '/api/v1/tabs/t1/lease/');
        rig.clock.at += 59_000;
        assert.equal(rig.leases.held(tab, instant(rig.clock.at)), 'yes');
        rig.clock.at += 2000;
        assert.equal(rig.leases.held(tab, instant(rig.clock.at)), 'no');
        await call(rig, 'POST', '/api/v1/tabs/t1/lease/');
        assert.equal((await call(rig, 'DELETE', '/api/v1/tabs/t1/lease/')).status, 204);
        assert.equal(rig.leases.held(tab, instant(rig.clock.at)), 'no');
    } finally { rig.api.close(); }
});

test('api.json is owner-only, matches the server, and goes with the server and its port', async () => {
    const rig = await startRig();
    const path = join(rig.dir, 'api.json');
    assert.equal(statSync(path).mode & 0o777, 0o600);
    const found = JSON.parse(readFileSync(path, 'utf8'));
    assert.equal(found.pid, process.pid);
    assert.equal(found.port, rig.port);
    rig.api.close();
    assert.throws(() => statSync(path));
    await new Promise((resolve) => setTimeout(resolve, 50));
    await assert.rejects(call(rig, 'GET', '/api/v1/health/'));
});
