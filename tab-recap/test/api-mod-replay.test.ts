import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LONG_POLL, ROUTE } from 'herdr-desktop-mods/tab-recap/contract';
import { PANE, SECOND, TAB, workRig } from '#test/support/work-rig.ts';
import type { Listener } from '#test/support/api-world.ts';

const LISTENERS: readonly Listener[] = ['tcp', 'socket'];
const tabPath = `${ROUTE.tabs}${encodeURIComponent(String(TAB))}/`;
const field = (value: unknown, key: string): unknown => (typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined);

test('every call the mod makes passes on the /api/v1 routes of both listeners, with the bodies it sends', async () => {
    const rig = await workRig({ owner: 'desktop' });
    try {
        writeFileSync(join(rig.world.dir, 'index.json'), JSON.stringify({ version: 1, tabs: [{ tab: String(TAB) }] }));
        writeFileSync(join(rig.world.dir, `${encodeURIComponent(String(TAB))}.json`), '{}');
        const need = String(rig.need());
        for (const listener of LISTENERS) {
            const call = (method: string, path: string, body?: object): ReturnType<typeof rig.world.call> => rig.world.call(listener, method, path, body === undefined ? {} : { body });
            const health = await rig.world.call(listener, 'GET', ROUTE.health, { token: null });
            assert.deepEqual([health.status, field(health.json(), 'isOk'), field(health.json(), 'version')], [200, true, 1]);
            assert.equal((await call('GET', ROUTE.tabs)).status, 200);
            assert.equal((await call('GET', tabPath)).status, 200);
            assert.equal((await call('GET', `${ROUTE.events}?since=0&wait=0`)).status, 200);
            assert.equal((await call('GET', `${ROUTE.events}?since=999999&wait=${LONG_POLL.wait}`)).status, 200);
            assert.equal((await call('POST', `${tabPath}${ROUTE.lease}`)).status, 200);
            assert.equal((await call('DELETE', `${tabPath}${ROUTE.lease}`)).status, 204);
            assert.equal((await call('POST', `${tabPath}${ROUTE.refresh}`, {})).status, 202);
            const preview = await call('POST', ROUTE.compactionPreview, { tab: String(TAB), pane: String(PANE), note: 'keep the schema' });
            assert.equal(preview.status, 200);
            assert.equal(typeof field(preview.json(), 'text'), 'string');
            const handoff = await call('POST', ROUTE.handoffPreview, { tab: String(TAB), from: String(PANE), to: String(SECOND) });
            assert.equal(handoff.status, 200);
            const empty = await call('POST', `${tabPath}${ROUTE.needs}${need}/${ROUTE.reply}`, { pane: String(PANE), text: '' });
            assert.equal(field(empty.json(), 'error'), 'empty-reply');
        }
    } finally { await rig.close(); }
});

test('the mod answer and compaction calls reach their commands through the same routes', async () => {
    const rig = await workRig({ owner: 'desktop' });
    try {
        writeFileSync(join(rig.world.dir, 'index.json'), JSON.stringify({ version: 1, tabs: [{ tab: String(TAB) }] }));
        writeFileSync(join(rig.world.dir, `${encodeURIComponent(String(TAB))}.json`), '{}');
        const need = String(rig.need());
        const started = await rig.world.call('tcp', 'POST', ROUTE.compactions, { body: { tab: String(TAB), pane: String(PANE), note: 'now' }, headers: { 'idempotency-key': 'a-key-for-one-compaction' } });
        assert.equal(started.status, 202);
        const answered = await rig.world.call('tcp', 'POST', `${tabPath}${ROUTE.needs}${need}/${ROUTE.answer}`);
        assert.deepEqual([answered.status, field(answered.json(), 'isOpen')], [200, false]);
    } finally { await rig.close(); }
});
