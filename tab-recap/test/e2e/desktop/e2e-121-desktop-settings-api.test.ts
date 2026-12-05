import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { desktopSettings, readSettings } from '#src/daemon/desktop-settings.ts';
import { call, json, startRig, type Rig } from '#test/desktop-api-support.ts';

let rig: Rig;
let config: string;
let saved: string | undefined;

const KEYS = ['HERDR_PLUGIN_CONFIG_DIR', 'TAB_RECAP_LOCALE', 'TAB_RECAP_RECAP_LANG', 'TAB_RECAP_GIT_NOTE', 'TAB_RECAP_EFFORT'] as const;
const kept: Record<string, string | undefined> = {};
const envFile = (): string => (existsSync(join(config, 'config.env')) ? readFileSync(join(config, 'config.env'), 'utf8') : '');
const put = (body: string, token?: string | null): ReturnType<typeof call> => call(rig, 'PUT', '/v1/settings', { body, ...(token === undefined ? {} : { token }) });

before(async () => {
    for (const key of KEYS) { kept[key] = process.env[key]; delete process.env[key]; }
    config = mkdtempSync(join(tmpdir(), 'e2e-121-config-'));
    process.env['HERDR_PLUGIN_CONFIG_DIR'] = config;
    saved = process.env['HERDR_PLUGIN_CONFIG_DIR'];
    rig = await startRig({ settings: desktopSettings });
});

after(() => {
    rig.api.close();
    for (const key of KEYS) {
        if (kept[key] === undefined) { delete process.env[key]; } else { process.env[key] = kept[key]; }
    }
    rmSync(config, { recursive: true, force: true });
});

test('GET answers the same list the shared settings function reports', { timeout: 30_000 }, async () => {
    assert.equal(saved, config);
    const reply = await call(rig, 'GET', '/v1/settings');
    assert.equal(reply.status, 200);
    assert.equal(reply.text, readSettings());
    assert.ok(Array.isArray((json(reply) as { settings: unknown[] }).settings));
});

test('PUT saves a value that the next GET shows and config.env holds', { timeout: 30_000 }, async () => {
    const reply = await put(JSON.stringify({ set: { gitNote: 'off', effort: 'high' } }));
    assert.equal(reply.status, 200);
    const body = json(reply) as { saved: string[]; rejected: unknown[]; settings: { id: string; value: string }[] };
    assert.deepEqual(body.saved.toSorted(), ['TAB_RECAP_EFFORT', 'TAB_RECAP_GIT_NOTE']);
    assert.deepEqual(body.rejected, []);
    const later = json(await call(rig, 'GET', '/v1/settings')) as { settings: { id: string; value: string }[] };
    assert.equal(later.settings.find((each) => each.id === 'gitNote')?.value, 'off');
    assert.equal(later.settings.find((each) => each.id === 'effort')?.value, 'high');
    assert.match(envFile(), /TAB_RECAP_GIT_NOTE=off/u);
});

test('a rejected value is listed under rejected and nothing is written for it', { timeout: 30_000 }, async () => {
    const written = envFile();
    const reply = await put(JSON.stringify({ set: { gitNote: 'maybe', nope: 'x' } }));
    assert.equal(reply.status, 200);
    const body = json(reply) as { saved: string[]; rejected: { id: string; why: string }[] };
    assert.deepEqual(body.rejected.map((each) => [each.id, each.why]), [['gitNote', 'unknown'], ['nope', 'unknown']]);
    assert.deepEqual(body.saved, []);
    assert.equal(envFile(), written);
});

test('bad bodies answer 400 bad-request', { timeout: 30_000 }, async () => {
    for (const body of ['', 'not json', '[]', '{}', '{"set":null}', '{"set":[]}', '{"set":{}}', '{"set":{"gitNote":1}}', '{"set":{"gitNote":"on","effort":true}}']) {
        const reply = await put(body);
        assert.deepEqual([reply.status, json(reply)], [400, { error: 'bad-request' }], body);
    }
});

test('a wrong token fails like every other route', { timeout: 30_000 }, async () => {
    for (const reply of [await call(rig, 'GET', '/v1/settings', { token: 'wrong' }), await put('{"set":{"gitNote":"on"}}', 'wrong'), await put('{"set":{"gitNote":"on"}}', null)]) {
        assert.deepEqual([reply.status, json(reply)], [401, { error: 'unauthorized' }]);
    }
    assert.deepEqual((await call(rig, 'PUT', '/v1/index', { token: 'wrong' })).status, 401);
});
