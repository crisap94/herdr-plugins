import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { TAB, PANE, workRig, type WorkOptions, type WorkRig } from '#test/support/work-rig.ts';
import type { Listener } from '#test/support/api-world.ts';

const LISTENERS: readonly Listener[] = ['tcp', 'socket'];
const field = (value: unknown, key: string): unknown => (typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined);

async function withRig(options: WorkOptions, body: (rig: WorkRig) => Promise<void>): Promise<void> {
    const rig = await workRig({ owner: 'desktop', ...options });
    try { await body(rig); } finally { await rig.close(); }
}

const pathOf = (rig: WorkRig, need: string = String(rig.need())): string => `/api/v1/tabs/${String(TAB)}/needs/${need}/_/reply/`;

describe('needs.reply', () => {
    for (const listener of LISTENERS) {
        test(`the body text is typed into the pane and the need is answered on ${listener}`, async () => {
            await withRig({}, async (rig) => {
                const need = String(rig.need());
                const sent = await rig.world.call(listener, 'POST', pathOf(rig, need), { body: { pane: String(PANE), text: 'use postgres' } });
                assert.equal(sent.status, 202);
                assert.deepEqual(sent.json(), { id: need, tab: String(TAB), isOpen: false });
                assert.deepEqual(rig.typed, ['w1:p1: use postgres']);
            });
        });
    }

    test('the text travels in the body and never in the query', async () => {
        await withRig({}, async (rig) => {
            const noBody = await rig.world.call('tcp', 'POST', `${pathOf(rig)}?pane=${String(PANE)}&text=use%20postgres`);
            assert.deepEqual([noBody.status, field(noBody.json(), 'code')], [400, 400001]);
            assert.deepEqual(rig.typed, []);
            const inBody = await rig.world.call('tcp', 'POST', `${pathOf(rig)}?text=ignored`, { body: { pane: String(PANE), text: 'from the body' } });
            assert.equal(inBody.status, 202);
            assert.deepEqual(rig.typed, ['w1:p1: from the body']);
        });
    });

    test('a tab the terminal host owns answers 409008 and types nothing', async () => {
        await withRig({ owner: 'terminal' }, async (rig) => {
            const sent = await rig.world.call('tcp', 'POST', pathOf(rig), { body: { pane: String(PANE), text: 'hi' } });
            assert.deepEqual([sent.status, field(sent.json(), 'code'), field(sent.json(), 'error')], [409, 409008, 'unsupported']);
            assert.deepEqual(rig.typed, []);
        });
    });

    test('each refusal has its code: empty 400005, too long 400004, bad pane 400001 naming pane, unknown pane 404003, unknown need 404004, unknown tab 404002, blocked 409005', async () => {
        await withRig({}, async (rig) => {
            const code = async (body: object, path: string = pathOf(rig)): Promise<unknown> => field((await rig.world.call('tcp', 'POST', path, { body })).json(), 'code');
            assert.equal(await code({ pane: String(PANE), text: '  ' }), 400005);
            assert.equal(await code({ pane: String(PANE), text: 'x'.repeat(4000) }), 400004);
            assert.equal(await code({ pane: String(PANE) }), 400001);
            assert.equal(await code({ pane: 'w9:p9', text: 'hi' }), 404003);
            assert.equal(await code({ pane: String(PANE), text: 'hi' }, pathOf(rig, 'nope')), 404004);
            assert.equal(await code({ pane: String(PANE), text: 'hi' }, `/api/v1/tabs/w9:t9/needs/${String(rig.need())}/_/reply/`), 404002);
            const bad = await rig.world.call('tcp', 'POST', pathOf(rig), { body: { pane: '', text: 'hi' } });
            assert.deepEqual([bad.status, field(bad.json(), 'code')], [400, 400001]);
            assert.deepEqual(rig.typed, []);
            rig.flags.blocked = true;
            assert.equal(await code({ pane: String(PANE), text: 'hi' }), 409005);
        });
    });

    test('the tab is republished after a reply and after an answer through the commands', async () => {
        await withRig({}, async (rig) => {
            const written: string[] = [];
            const write = rig.store.views.writeTab.bind(rig.store.views);
            rig.store.views.writeTab = (view): void => { written.push(String(view.tab)); write(view); };
            const need = String(rig.need());
            const sent = await rig.world.call('tcp', 'POST', pathOf(rig, need), { body: { pane: String(PANE), text: 'go' } });
            assert.equal(sent.status, 202);
            assert.deepEqual(written, [String(TAB)]);
            const refused = await rig.world.call('tcp', 'POST', pathOf(rig, need), { body: { pane: String(PANE), text: 'again' } });
            assert.equal(refused.status, 409);
            assert.deepEqual(written, [String(TAB)]);
        });
        await withRig({}, async (rig) => {
            const written: string[] = [];
            const write = rig.store.views.writeTab.bind(rig.store.views);
            rig.store.views.writeTab = (view): void => { written.push(String(view.tab)); write(view); };
            const answered = await rig.world.call('tcp', 'POST', `/api/v1/tabs/${String(TAB)}/needs/${String(rig.need())}/_/answer/`);
            assert.equal(answered.status, 200);
            assert.deepEqual(written, [String(TAB)]);
        });
    });
});
