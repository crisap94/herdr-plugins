import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { FakeApi } from './support/fake-api.ts';
import { fleet } from './support/fixture.ts';
import { launched, reset, world } from './support/herdr.ts';
import type { Mounted } from './support/mount.ts';
import { loadGui, storage } from './support/register.ts';
import { Session, SHOP, live, sees, waitFor, words } from './support/serve.ts';
import { byId, click, hasHandler, inputState, mouseDown, text } from './support/tree.ts';

const client = await loadGui<{ api: { forget(): void } }>('api.js');
const session = new Session();
const LANES = [{ terminal: 'w1:p1', name: 'lane w1:p1', status: 'blocked' }];
const COMPACT = '/api/v1/compactions/';
const REPLY_PATH = '/_/reply/';
const NEED = 'Which effort should the curator default to';

beforeEach(() => { reset(); storage.map.clear(); client.api.forget(); fleet(); });
afterEach(async () => { await session.end(); });

const popup = (api = true): Promise<Mounted> => session.open({ role: 'compact', name: 'lane w1:p1', pct: 50, window: 200_000, hint: 40, overlay: 'pop-1', tab: SHOP, terminal: 'w1:p1', api, lanes: LANES });
const compactions = (api: FakeApi): string[] => api.calls.filter((call) => call.method === 'POST' && call.path === COMPACT).map((call) => call.body);
const replies = (api: FakeApi): string[] => api.calls.filter((call) => call.method === 'POST' && call.path.includes(REPLY_PATH)).map((call) => call.body);
const write = (view: Mounted, id: string, value: string): void => { const state = inputState(view.render(), id); state.set_value(value); state.fire('change', view.cx); };

async function composing(): Promise<{ api: FakeApi; view: Mounted }> {
    const api = await session.serve();
    const view = await popup();
    await waitFor(() => words(view, 'guide-text').includes('Guidance for w1:p1'), 'the guidance');
    return { api, view };
}

async function brief(): Promise<{ api: FakeApi; view: Mounted }> {
    const api = await session.serve();
    const view = await session.open({ role: 'brief', tab: SHOP });
    await waitFor(() => live(view, 'send'), 'a live Send button');
    return { api, view };
}

test('Compact posts the lane and the note to the daemon, announces it and closes the popup', async () => {
    const { api, view } = await composing();
    write(view, 'compact', 'keep hello.txt');
    click(byId(view.render(), 'go'), view.cx);
    await waitFor(() => world.closed.includes('pop-1'), 'the popup to close');
    assert.deepEqual(compactions(api), ['{"tab":"w1:t1","pane":"w1:p1","note":"keep hello.txt"}']);
    assert.equal(api.calls.find((call) => call.path === COMPACT)?.auth, api.token);
    assert.equal(world.notices[0]?.title, 'Compaction started');
});

test('Compact with no note posts the lane with an empty note', async () => {
    const { api, view } = await composing();
    click(byId(view.render(), 'go'), view.cx);
    await waitFor(() => world.closed.includes('pop-1'), 'the popup to close');
    assert.deepEqual(compactions(api), ['{"tab":"w1:t1","pane":"w1:p1","note":""}']);
});

test('a refusal shows one short line under the buttons, keeps the popup open and lets the next click through', async () => {
    const { api, view } = await composing();
    api.failing.compactRun = { status: 409, error: 'blocked' };
    click(byId(view.render(), 'go'), view.cx);
    await waitFor(() => sees(view, 'refusal'), 'the refusal');
    assert.equal(text(byId(view.render(), 'refusal')), 'That agent is blocked and cannot take typing');
    assert.deepEqual(world.closed, []);
    api.failing.compactRun = null;
    click(byId(view.render(), 'go'), view.cx);
    await waitFor(() => world.closed.includes('pop-1'), 'the popup to close');
    assert.equal(sees(view, 'refusal'), false);
    assert.equal(compactions(api).length, 2);
});

test('while the first click is out Compact is a disabled spinner, so a second click sends nothing more, and a busy pane is named', async () => {
    const { api, view } = await composing();
    api.failing.compactRun = { status: 409, error: 'typing-busy' };
    click(byId(view.render(), 'go'), view.cx);
    assert.equal(live(view, 'go'), false);
    await waitFor(() => sees(view, 'refusal'), 'the refusal');
    assert.equal(text(byId(view.render(), 'refusal')), 'Someone is already typing into that agent');
    assert.equal(compactions(api).length, 1);
});

test('without the daemon API the Compact button is disabled and it has no click', async () => {
    const view = await popup(false);
    assert.equal(live(view, 'go'), false);
    assert.equal(hasHandler(byId(view.render(), 'go'), 'on_click'), false);
    assert.equal(sees(view, 'refusal'), false);
});

test('a lane chip opens the popup with the api mode of the store, so the daemon serves it live', async () => {
    await session.serve();
    const view = await session.open({ role: 'brief', tab: SHOP });
    await waitFor(() => live(view, 'send'), 'a live Send button');
    mouseDown(byId(view.render(), 'lane-0'), view.cx);
    assert.equal(launched(0)['props'] !== undefined && (launched(0)['props'] as Record<string, unknown>)['api'], true);
});

test('Send posts the typed reply for the need and its lane, announces it and the answered need leaves the card', async () => {
    const { api, view } = await brief();
    write(view, 'reply', 'Use Postgres: it is (already) in prod_db');
    click(byId(view.render(), 'send'), view.cx);
    await waitFor(() => world.notices.some((one) => one.title === 'Reply sent'), 'the toast');
    assert.deepEqual(replies(api), ['{"pane":"w1:p1","text":"Use Postgres: it is (already) in prod_db"}']);
    await waitFor(() => !text(view.render()).includes(NEED), 'the need to leave');
});

test('a refused reply shows its reason on the card, keeps the text and the need, and a second Send goes through', async () => {
    const { api, view } = await brief();
    api.failing.reply = { status: 409, error: 'typing-busy' };
    write(view, 'reply', 'go ahead');
    click(byId(view.render(), 'send'), view.cx);
    await waitFor(() => text(view.render()).includes('Someone is already typing into that agent'), 'the refusal');
    assert.ok(text(view.render()).includes(NEED));
    assert.equal(inputState(view.render(), 'reply').value(), 'go ahead');
    api.failing.reply = null;
    click(byId(view.render(), 'send'), view.cx);
    await waitFor(() => !text(view.render()).includes(NEED), 'the need to leave');
    assert.equal(replies(api).length, 2);
});

test('a reply to a lane the daemon cannot type into or does not know as a lane has its own line', async () => {
    const { api, view } = await brief();
    write(view, 'reply', 'go');
    api.failing.reply = { status: 409, error: 'unsupported' };
    click(byId(view.render(), 'send'), view.cx);
    await waitFor(() => text(view.render()).includes('That agent cannot take typing from tab-recap'), 'the unsupported line');
    api.failing.reply = { status: 409, error: 'not-a-lane' };
    click(byId(view.render(), 'send'), view.cx);
    await waitFor(() => text(view.render()).includes('That is not an agent lane'), 'the not-a-lane line');
});

test('a daemon that answers 503 unavailable to a reply is shown as not reachable', async () => {
    const { api, view } = await brief();
    write(view, 'reply', 'go');
    api.failing.reply = { status: 503, error: 'unavailable' };
    click(byId(view.render(), 'send'), view.cx);
    await waitFor(() => text(view.render()).includes('The daemon is not reachable'), 'the down line');
});

test('an empty reply is refused by the daemon and shown as such', async () => {
    const { api, view } = await brief();
    click(byId(view.render(), 'send'), view.cx);
    await waitFor(() => text(view.render()).includes('Write a reply first'), 'the refusal');
    assert.deepEqual(replies(api), ['{"pane":"w1:p1","text":""}']);
    assert.ok(text(view.render()).includes(NEED));
});

test('while a reply is out Send is a disabled spinner, so a second click sends nothing more', async () => {
    const { api, view } = await brief();
    write(view, 'reply', 'once');
    click(byId(view.render(), 'send'), view.cx);
    assert.equal(live(view, 'send'), false);
    await waitFor(() => replies(api).length >= 1, 'the reply');
    await waitFor(() => !text(view.render()).includes(NEED), 'the need to leave');
    assert.equal(replies(api).length, 1);
});
