import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { instant, must, parseNonEmptyText, parseScopeId, parseSessionKey, parseText } from '@stateforge-labs/session-ledger';
import { NO, YES } from '#src/recap/domain/gui-tab-parts.ts';
import { parsePid } from '#src/recap/domain/pid.ts';
import type { DaemonView } from '#src/ports/daemon-commands.ts';
import { apiWorld } from '#test/support/api-world.ts';
import { FakeApi, until } from './support/fake-api.ts';
import { docPath, fleet, patchDoc, type Json } from './support/fixture.ts';
import { GUI_DIR, reset, world } from './support/herdr.ts';
import { mount, type Mounted } from './support/mount.ts';
import { byId, click, hasId } from './support/tree.ts';
import { loadGui, settle, settleSlow, storage } from './support/register.ts';

interface Answer {
    readonly ok: boolean;
    readonly status: number;
    readonly text: string;
}

interface Outcome {
    readonly ok: boolean;
    readonly reason?: string;
    readonly text?: string;
}

interface Client {
    api: {
        forget(): void;
        get(path: string): Promise<Answer | null>;
        post(path: string): Promise<Answer | null>;
        single(path: string): Promise<{ res: Answer | null }>;
        has(feature: string): boolean;
    };
}

interface Commands {
    touchMarker(tab: string): Promise<void>;
    clearMarker(tab: string): Promise<void>;
    refreshTab(tab: string): Promise<unknown>;
    restartDaemon(): Promise<boolean>;
    ensureDaemon(): Promise<boolean>;
    jumpToLane(tab: string, terminal: string): void;
    compactLane(tab: string, terminal: string, note: string): Promise<Outcome>;
    replyToLane(tab: string, terminal: string, need: string, text: string): Promise<Outcome>;
}

interface StoreModule {
    Store: new () => {
        daemon: string | null;
        mode: string;
        feed: { attach(): Promise<boolean> };
        followHost(): Promise<void>;
        indexFromApi(): Promise<{ rows: Json[]; state: string } | null>;
        docFromApi(tab: string): Promise<{ state: string; doc: Json | null } | null>;
    };
}

interface Messages {
    compactMessage(tab: string, pane: string, note: string): Promise<Outcome>;
    handoffMessage(tab: string, from: string, to: string): Promise<Outcome>;
}

interface Answers {
    answerNeed(tab: string, id: string): Promise<Outcome>;
}

interface SettingsModule {
    readSettings(): Promise<{ body: { settings: Json[]; locale: Json } | null; failure: string | null }>;
    saveSettings(pairs: [string, string][]): Promise<{ body: { settings: Json[]; locale: Json; rejected?: Json[] } | null; failure: string | null }>;
}

const client = await loadGui<Client>('api.js');
const commands = await loadGui<Commands>('commands.js');
const messages = await loadGui<Messages>('messages.js');
const answers = await loadGui<Answers>('answer.js');
const settings = await loadGui<SettingsModule>('settings.js');
const storeMod = await loadGui<StoreModule>('store.js');
const SHOP = 'w1:t1';
const TAB = 'w1%3At1';
const HEALTHS = new Set(['/api/v1/health/']);
const NEW_SETTING = { id: 'locale', env: 'TAB_RECAP_LOCALE', kind: 'choice', value: 'es', options: ['auto', 'en', 'es'], isLocked: false, appliesOn: 'now', labels: { es: 'Español' }, isOtherAllowed: false };
const MOD_SETTING = { id: 'locale', env: 'TAB_RECAP_LOCALE', kind: 'choice', value: 'es', options: ['auto', 'en', 'es'], locked: false, labels: { es: 'Español' }, other: false };

const realDaemonView = (state: 'serving' | 'stopping'): DaemonView => ({ pid: must(parsePid(1)), plugin: must(parseText('3.22.3')), startedAt: instant(1), beatAt: instant(1), state, slots: { hooks: 'on', view: 'on', roll: 'off', timing: 'on', agent: 'off' } });

let live: FakeApi[] = [];
let views: Mounted[] = [];

async function serve(): Promise<FakeApi> {
    const api = await FakeApi.start();
    live.push(api);
    api.tabs.set(SHOP, world.files.get(docPath(SHOP)) ?? '{}');
    api.advertise();
    return api;
}

const seen = (api: FakeApi): string[] => api.calls.filter((call) => !HEALTHS.has(call.path)).map((call) => `${call.method} ${call.path}`);
const desk = (): string[][] => world.execLog.filter((call) => call.command === 'tab-recap-desktop' && call.argv[0] !== 'settings').map((call) => call.argv.slice());
const lanesOf = (text: string): Json[] => (JSON.parse(text) as { lanes: Json[] }).lanes;
const mixed = (api: FakeApi): number => api.calls.filter((call) => call.path.includes(api.token)).length;

beforeEach(() => { reset(); storage.map.clear(); client.api.forget(); fleet(); live = []; views = []; });

afterEach(async () => {
    await Promise.all(views.map((view) => view.close()));
    await Promise.all(live.map((api) => api.stop()));
});

describe('the mod against a daemon', () => {
    test('reads health first and sends the token in the X-Auth-Token header, never in a URL', async () => {
        const api = await serve();
        await commands.touchMarker(SHOP);
        await commands.refreshTab(SHOP);
        assert.ok(HEALTHS.has(api.calls[0]?.path ?? ''));
        assert.equal(api.calls[0]?.auth, '');
        assert.ok(api.calls.filter((call) => !HEALTHS.has(call.path)).every((call) => call.auth === api.token));
        assert.equal(mixed(api), 0);
        assert.equal(client.api.has('tabs'), true);
    });

    test('the index and the tab document come back in one shape, lanes of other machines untouched', async () => {
        patchDoc(SHOP, (doc) => { const lanes = doc['lanes'] as Json[]; if (lanes[0] !== undefined) { lanes[0]['machine'] = 'build-box'; } });
        const api = await serve();
        api.tabs.set(SHOP, world.files.get(docPath(SHOP)) ?? '{}');
        const index = await client.api.get('/api/v1/tabs/');
        const tabs = (JSON.parse(index?.text ?? '{}') as { results?: Json[] }).results ?? [];
        assert.ok(tabs.length > 0);
        assert.ok(tabs.every((row) => typeof row['tab'] === 'string'));
        const doc = await client.api.get(`/api/v1/tabs/${TAB}/`);
        assert.deepEqual(lanesOf(doc?.text ?? '{}').map((lane) => lane['machine']), ['build-box', undefined]);
        assert.ok(seen(api).includes('GET /api/v1/tabs/'));
        assert.ok(seen(api).includes(`GET /api/v1/tabs/${TAB}/`));
    });

    test('the lease and the refresh use the lease and refresh routes, and nothing runs', async () => {
        const api = await serve();
        await commands.touchMarker(SHOP);
        await commands.clearMarker(SHOP);
        await commands.refreshTab(SHOP);
        assert.deepEqual(seen(api), [`POST /api/v1/tabs/${TAB}/lease/`, `DELETE /api/v1/tabs/${TAB}/lease/`, `POST /api/v1/tabs/${TAB}/_/refresh/`]);
        assert.deepEqual(world.execLog.filter((call) => call.command !== 'printenv'), []);
    });

    test('a refresh answered with an error by a live daemon does not run the command, and a down daemon runs it', async () => {
        const api = await serve();
        api.status = 500;
        await commands.refreshTab(SHOP);
        assert.deepEqual(desk(), []);
        await api.stop();
        live = [];
        client.api.forget();
        await commands.refreshTab(SHOP);
        assert.deepEqual(desk(), [['refresh', SHOP]]);
    });

    test('the reply carries its text and a key', async () => {
        const api = await serve();
        const done = await commands.replyToLane(SHOP, 'w1:p1', 'n1', 'Use Postgres & more');
        assert.equal(done.ok, true);
        assert.deepEqual(api.replied, [`${SHOP}:n1:w1:p1:Use Postgres & more`]);
        const sent = api.calls.filter((one) => one.path.includes('reply'));
        assert.deepEqual(sent.map((one) => one.method), ['POST']);
        const [call] = sent;
        if (call === undefined) {
            throw new Error('no reply');
        }
        assert.equal(call.path, `/api/v1/tabs/${TAB}/needs/n1/_/reply/`);
        assert.deepEqual(JSON.parse(call.body), { pane: 'w1:p1', text: 'Use Postgres & more' });
        assert.deepEqual(api.replyKeys, [call.key]);
        assert.notEqual(call.key, '');
    });

    test('a refused reply and a refused compaction name the reason', async () => {
        const api = await serve();
        api.failing.reply = { status: 409, error: 'typing-busy' };
        assert.deepEqual(await commands.replyToLane(SHOP, 'w1:p1', 'n1', 'x'), { ok: false, reason: 'busy' });
        api.failing.compactRun = { status: 400, error: 'note-too-long' };
        assert.deepEqual(await commands.compactLane(SHOP, 'w1:p1', 'x'), { ok: false, reason: 'noteTooLong' });
    });

    test('a compaction posts its lane and its note, with an empty note kept as a string', async () => {
        const api = await serve();
        assert.equal((await commands.compactLane(SHOP, 'w1:p1', 'keep it')).ok, true);
        assert.equal((await commands.compactLane(SHOP, 'w1:p1', '')).ok, true);
        assert.deepEqual(api.compacted.map((one) => (one as Json)['note']), ['keep it', '']);
        assert.deepEqual(api.compacted.map((one) => (one as Json)['tab']), [SHOP, SHOP]);
        assert.ok(api.compacted.every((one) => typeof (one as Json)['key'] === 'string' && (one as Json)['key'] !== ''));
    });

    test('the compaction and handoff messages read the same', async () => {
        const api = await serve();
        const compact = await messages.compactMessage(SHOP, 'w1:p1', 'a note');
        assert.deepEqual(compact, { ok: true, text: 'Guidance for w1:p1: a note', limit: 3000, model: false });
        const handoff = await messages.handoffMessage(SHOP, 'w1:p1', 'w1:p2');
        assert.deepEqual(handoff, { ok: true, text: 'Handoff from w1:p1 to w1:p2', limit: 3000, model: undefined });
        assert.deepEqual(api.previews, [{ tab: SHOP, pane: 'w1:p1', note: 'a note' }, { tab: SHOP, from: 'w1:p1', to: 'w1:p2' }]);
    });

    test('marking a need done uses the answer route, and a refusal keeps its reason', async () => {
        const api = await serve();
        assert.deepEqual(await answers.answerNeed(SHOP, 'n1'), { ok: true });
        assert.deepEqual(seen(api).filter((call) => call.includes('answer')), [`POST /api/v1/tabs/${TAB}/needs/n1/_/answer/`]);
        api.failing.answer = { status: 409, error: 'not-a-need' };
        assert.deepEqual(await answers.answerNeed(SHOP, 'n1'), { ok: false, reason: 'notNeed' });
    });

    test('the settings are read and saved over GET and PATCH, in the shape the settings page reads', async () => {
        const api = await serve();
        api.settingsReply = (method): { status: number; body: unknown } => ({ status: 200, body: { results: [NEW_SETTING], effectiveLocale: 'es', ...(method === 'PATCH' ? { saved: ['locale'], rejected: [], isRewriting: false, isRestartNeeded: false } : {}) } });
        const read = await settings.readSettings();
        assert.deepEqual([read.body?.settings, read.body?.locale], [[MOD_SETTING], { setting: 'es', effective: 'es' }]);
        const saved = await settings.saveSettings([['locale', 'es']]);
        assert.deepEqual([saved.body?.settings, saved.body?.rejected], [[MOD_SETTING], []]);
        assert.deepEqual(api.settingsSent, [{ locale: 'es' }]);
        assert.deepEqual(seen(api), ['GET /api/v1/settings/', 'PATCH /api/v1/settings/']);
        assert.deepEqual(desk(), []);
    });

    test('events come back with their epoch and a reset flag', async () => {
        const api = await serve();
        api.publish('index');
        const first = await client.api.single('/api/v1/events/?since=0&wait=25');
        const body = JSON.parse(first.res?.text ?? '{}') as { results: Json[]; seq: number; epoch: number; isReset: boolean };
        assert.equal(body.results.length, 1);
        assert.equal(body.results[0]?.['topic'], 'index');
        assert.equal(body.epoch, api.epoch);
        assert.equal(body.isReset, false);
        api.resetNext = true;
        const second = await client.api.single('/api/v1/events/?since=1&wait=25');
        assert.equal((JSON.parse(second.res?.text ?? '{}') as { isReset: boolean }).isReset, true);
    });

    test('a new epoch reloads the index and the open tab', async () => {
        const api = await serve();
        const view = await mount({ role: 'brief', tab: SHOP });
        views.push(view);
        await until(() => api.holds.length === 1, 'the long poll');
        const count = (paths: readonly string[]): number => api.calls.filter((call) => call.method === 'GET' && paths.includes(call.path)).length;
        const reads = (): number => count(['/api/v1/tabs/']);
        const docs = (): number => count([`/api/v1/tabs/${TAB}/`]);
        const [before, docsBefore] = [reads(), docs()];
        api.epoch += 1;
        api.publish('notice');
        await until(() => reads() > before && docs() > docsBefore, 'the index and the open tab read again');
        await until(() => api.holds.length === 1, 'the long poll again');
    });
});

describe('restart and ensure', () => {
    test('a live daemon with the daemon group restarts through the API and nothing runs', async () => {
        const api = await serve();
        assert.equal(await commands.restartDaemon(), true);
        assert.equal(api.restarts, 1);
        assert.deepEqual(seen(api), ['POST /api/v1/daemon/_/restart/']);
        assert.deepEqual(desk(), []);
    });

    test('a live daemon that refuses the restart runs no command', async () => {
        const api = await serve();
        api.restartFailure = { status: 503, error: 'daemon-stopping' };
        assert.equal(await commands.restartDaemon(), true);
        assert.deepEqual(desk(), []);
    });

    test('a refused restart of a daemon that is up clears the down notice and runs no stop or start', async () => {
        world.execReply = (command, argv): { code: number; stdout: string; stderr: string } | null => (argv[0] === 'ensure' ? { code: 1, stdout: '', stderr: '' } : null);
        const view = await mount({ role: 'brief', tab: SHOP });
        views.push(view);
        assert.ok(hasId(view.render(), 'n-down'));
        const api = await serve();
        api.restartFailure = { status: 503, error: 'daemon-stopping' };
        world.execReply = (): null => null;
        click(byId(view.render(), 'restart'), view.cx);
        await until(() => api.restarts === 0 && api.calls.some((call) => call.path === '/api/v1/daemon/_/restart/') && !hasId(view.render(), 'n-down'), 'the notice gone');
        assert.deepEqual(desk(), [['ensure']]);
    });

    test('the marker file stands in for the lease only when the daemon has no room for another lease', async () => {
        const api = await serve();
        api.leaseFailure = { status: 429, error: 'too-many-leases' };
        await commands.touchMarker(SHOP);
        assert.equal(world.execLog.filter((call) => call.command === 'touch').length, 1);
        api.leaseFailure = { status: 404, error: 'unknown-tab' };
        await commands.touchMarker(SHOP);
        api.leaseFailure = { status: 500, error: 'internal' };
        await commands.touchMarker(SHOP);
        assert.equal(world.execLog.filter((call) => call.command === 'touch').length, 1);
    });

    test('a live daemon without the daemon group and a down one restart through the commands', async () => {
        const grouped = await serve();
        grouped.features = ['tabs', 'events'];
        assert.equal(await commands.restartDaemon(), true);
        assert.equal(grouped.restarts, 0);
        assert.deepEqual(desk(), [['stop'], ['start'], ['ensure']]);
        reset();
        fleet();
        client.api.forget();
        await grouped.stop();
        live = [];
        assert.equal(await commands.restartDaemon(), true);
        assert.deepEqual(desk(), [['stop'], ['start'], ['ensure']]);
    });

    test('ensure runs the command only when health fails', async () => {
        const api = await serve();
        assert.equal(await commands.ensureDaemon(), true);
        assert.deepEqual(desk(), []);
        await api.stop();
        live = [];
        client.api.forget();
        assert.equal(await commands.ensureDaemon(), true);
        assert.deepEqual(desk(), [['ensure']]);
    });

    test('a window opening against a live daemon does not run ensure', async () => {
        const api = await serve();
        const view = await mount({ role: 'fleet' });
        views.push(view);
        await until(() => api.holds.length === 1, 'the long poll');
        await settleSlow();
        assert.deepEqual(desk(), []);
    });
});

describe('answers of the daemon', () => {
    test('a 503 unavailable names the down reason and runs no command', async () => {
        const api = await serve();
        api.failing.reply = { status: 503, error: 'unavailable' };
        api.failing.compactRun = { status: 503, error: 'unavailable' };
        assert.deepEqual(await commands.replyToLane(SHOP, 'w1:p1', 'n1', 'hello'), { ok: false, reason: 'down' });
        assert.deepEqual(await commands.compactLane(SHOP, 'w1:p1', ''), { ok: false, reason: 'down' });
        assert.deepEqual(desk(), []);
        assert.ok(await commands.ensureDaemon());
    });

    test('only the settings read takes a 503 unavailable as its cue to use the command', async () => {
        const api = await serve();
        api.settingsReply = (): { status: number; body: unknown } => ({ status: 503, body: { code: 503001, error: 'unavailable', message: 'unavailable' } });
        const read = await settings.readSettings();
        assert.deepEqual([read.body, read.failure], [null, 'down']);
        assert.equal(world.execLog.filter((call) => call.argv[0] === 'settings').length, 1);
        api.settingsReply = (): { status: number; body: unknown } => ({ status: 500, body: { code: 500001, error: 'internal', message: 'internal' } });
        const failed = await settings.readSettings();
        assert.deepEqual([failed.body, failed.failure], [null, 'command']);
    });

    test('a daemon that answers 401 for the token is asked again once, and a rolled daemon is found by api.json', async () => {
        const api = await serve();
        api.unauthorizedNext = 1;
        assert.equal((await commands.replyToLane(SHOP, 'w1:p1', 'n1', 'hello')).ok, true);
        const sent = api.calls.filter((call) => call.path.includes('reply'));
        assert.equal(sent.length, 2);
        assert.equal(sent[0]?.key, sent[1]?.key);
        assert.ok((sent[0]?.key ?? '') !== '');
        await settle();
        assert.equal(world.files.has(`${GUI_DIR}/api.json`), true);
    });

    test('a post that loses its connection is not sent again', async () => {
        const api = await serve();
        api.dropNext = 1;
        assert.equal((await commands.replyToLane(SHOP, 'w1:p1', 'n1', 'hello')).ok, false);
        assert.equal(api.calls.filter((call) => call.path.includes('reply')).length, 1);
        assert.deepEqual(api.replied, []);
    });
});

describe('the mod modules against the real API router', () => {
    test('every mod route builder (commands including hc: skip, messages, answer, settings, store, feed) matches the real router contract', async () => {
        const settingView = { id: must(parseNonEmptyText('locale')), env: must(parseNonEmptyText('TAB_RECAP_LOCALE')), kind: 'choice' as const, value: must(parseText('es')), options: [must(parseText('auto')), must(parseText('en')), must(parseText('es'))], labels: new Map([[must(parseText('es')), must(parseText('Español'))]]), isOtherAllowed: NO, isLocked: NO, appliesOn: 'now' as const };
        const real = await apiWorld({
            commands: {
                hosts: () => Promise.resolve({ kind: 'ok', value: [{ id: 'desktop', isOn: YES, state: 'connected', socket: null, daemon: 'serving', text: must(parseText('desktop')) }] }),
                compact: () => Promise.resolve({ kind: 'ok', value: { compactions: [], isAskingNote: NO, text: must(parseText('queued')) } }),
                replyToNeed: () => Promise.resolve({ kind: 'ok', value: { id: must(parseNonEmptyText('n1')), tab: must(parseScopeId(SHOP)), isOpen: NO } }),
                answerNeed: () => Promise.resolve({ kind: 'ok', value: { id: must(parseNonEmptyText('n1')), tab: must(parseScopeId(SHOP)), isOpen: NO } }),
                previewCompaction: () => Promise.resolve({ kind: 'ok', value: { tab: must(parseScopeId(SHOP)), pane: must(parseSessionKey('w1:p1')), laneKind: must(parseText('agent')), text: must(parseText('guide')) } }),
                previewHandoff: () => Promise.resolve({ kind: 'ok', value: { tab: must(parseScopeId(SHOP)), from: must(parseSessionKey('w1:p1')), to: must(parseSessionKey('w1:p2')), text: must(parseText('handoff')), info: null } }),
                settings: () => Promise.resolve({ kind: 'ok', value: { settings: [settingView], effectiveLocale: must(parseText('es')) } }),
                saveSettings: () => Promise.resolve({ kind: 'ok', value: { settings: [settingView], effectiveLocale: must(parseText('es')), saved: [must(parseNonEmptyText('locale'))], rejected: [], isRewriting: NO, isRestartNeeded: NO } }),
                daemon: () => Promise.resolve({ kind: 'ok', value: realDaemonView('serving') }),
                restart: () => Promise.resolve({ kind: 'ok', value: realDaemonView('stopping') }),
            },
        });
        try {
            world.files.set(`${GUI_DIR}/api.json`, readFileSync(join(real.dir, 'api.json'), 'utf8'));
            client.api.forget();

            commands.jumpToLane('hc:claude:123', 'term-hc');
            commands.jumpToLane(SHOP, 'w1:p1');
            assert.deepEqual(world.runLog, [
                { name: 'pane.focus', args: { terminal: 'term-hc' } },
                { name: 'tab.select', args: { id: SHOP } },
                { name: 'pane.focus', args: { terminal: 'w1:p1' } },
            ]);

            const store = new storeMod.Store();
            assert.equal(await store.feed.attach(), true);
            await store.followHost();
            assert.equal(store.daemon, 'running');
            assert.equal((await store.indexFromApi())?.state, 'ready');
            assert.equal((await store.docFromApi(SHOP))?.state, 'missing');

            real.bus.publish('index', null);
            const polled = await client.api.single('/api/v1/events/?since=0&wait=5');
            assert.equal(polled.res?.ok, true);

            await commands.touchMarker(SHOP);
            await commands.clearMarker(SHOP);
            const refreshed = await commands.refreshTab(SHOP) as Answer | null;
            assert.notEqual(refreshed?.status, 404);
            assert.notEqual(refreshed?.status, 400);

            const compact = await commands.compactLane(SHOP, 'w1:p1', 'keep it');
            assert.equal(compact.ok, true);
            const reply = await commands.replyToLane(SHOP, 'w1:p1', 'n1', 'yes');
            assert.equal(reply.ok, true);
            const compactPreview = await messages.compactMessage(SHOP, 'w1:p1', 'note');
            assert.equal(compactPreview.ok, true);
            const handoffPreview = await messages.handoffMessage(SHOP, 'w1:p1', 'w1:p2');
            assert.equal(handoffPreview.ok, true);
            assert.equal((await answers.answerNeed(SHOP, 'n1')).ok, true);

            const read = await settings.readSettings();
            assert.equal(read.failure, null);
            const saved = await settings.saveSettings([['locale', 'es']]);
            assert.equal(saved.failure, null);
            assert.equal(await commands.restartDaemon(), true);
        } finally {
            await real.close();
        }
    });
});
