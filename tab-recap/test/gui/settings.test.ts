import { afterEach, test } from 'node:test';
import { environmentName } from '@stateforge-labs/session-ledger';
import { textOf, type Text } from '@stateforge-labs/session-ledger';
import assert from 'node:assert/strict';
import { apply, rawSettingsFrom, settingIds, settingsJson } from '#src/daemon/desktop-settings-model.ts';
import { draftFrom, type Draft } from '#src/recap/application/setup-keys.ts';
import { fleet } from './support/fixture.ts';
import { DARK, reset, world } from './support/herdr.ts';
import { dataOf } from './support/kit.ts';
import { FakeApi, until } from './support/fake-api.ts';
import { mount, type Mounted } from './support/mount.ts';
import { loadGui, settle } from './support/register.ts';
import { all, byId, callsOf, click, hasId, iconsOf, idsOf, inputState, press, pressTrigger, text } from './support/tree.ts';

const models = { claude: textOf(''), codex: textOf('gpt-6-luna'), opencode: textOf(''), antigravity: textOf(''), custom: textOf(''), endpoint: textOf('') };
let draft: Draft = draftFrom({ backend: 'codex', models }, rawSettingsFrom(() => undefined));
let failing = false;

const body = (): string => JSON.stringify({ locale: { setting: draft.locale, effective: draft.locale === 'auto' ? 'en' : draft.locale }, settings: JSON.parse(settingsJson(draft, {})) });

function daemon(): void {
    world.execReply = (_command, argv): { code: number; stdout: string; stderr: string } | null => {
        if (argv[0] !== 'settings') {
            return null;
        }
        if (failing) {
            return { code: 1, stdout: '', stderr: 'boom' };
        }
        if (argv[1] === 'set') {
            draft = apply(draft, {}, new Map(argv.slice(2).map((word): [Text, Text] => [textOf(word.slice(0, word.indexOf('='))), textOf(word.slice(word.indexOf('=') + 1))]))).draft;
        }
        return { code: 0, stdout: body(), stderr: '' };
    };
}

const sets = (): string[][] => world.execLog.filter((call) => call.argv[0] === 'settings' && call.argv[1] === 'set').map((call) => call.argv.slice(2));

async function opened(): Promise<Mounted> {
    const view = await mount({ role: 'fleet' });
    click(byId(view.render(), 'gear'), view.cx);
    await settle();
    return view;
}

const client = await loadGui<{ api: { forget(): void } }>('api.js');
let served: FakeApi[] = [];

afterEach(async () => { await Promise.all(served.map((api) => api.stop())); });

test.beforeEach(() => {
    served = [];
    client.api.forget();
    reset();
    fleet();
    failing = false;
    draft = draftFrom({ backend: 'codex', models }, rawSettingsFrom(() => undefined));
    daemon();
});

test('the gear opens the settings page, which loads the current values', async () => {
    const view = await opened();
    const tree = view.render();
    assert.ok(hasId(tree, 'settings'));
    assert.ok(!hasId(tree, 'fleet-list'));
    assert.match(text(tree), /Interface language/);
    assert.match(text(tree), /GENERAL/);
    assert.ok(world.execLog.some((call) => call.argv[0] === 'settings' && call.argv.length === 1));
});

test('every setting the terminal pane offers is a row of a named group, none falls into Other', async () => {
    const view = await opened();
    const tree = view.render();
    assert.deepEqual(idsOf(tree, 'setting-').map((id) => id.slice('setting-'.length)).toSorted((a, b) => a.localeCompare(b)), [...settingIds].toSorted((a, b) => a.localeCompare(b)));
    assert.doesNotMatch(text(tree), /\bOTHER\b/);
});

test('a toggle saves through the settings command, with the flipped value', async () => {
    const view = await opened();
    click(byId(view.render(), 'set-gitNote'), view.cx);
    await settle();
    assert.deepEqual(sets(), [['gitNote=off']]);
    assert.equal(draft.gitNote, 'off');
    assert.match(text(view.render()), /Saved/);
});

test('a select saves the picked option', async () => {
    const view = await opened();
    click(byId(view.render(), 'set-effort-high'), view.cx);
    await settle();
    assert.deepEqual(sets(), [['effort=high']]);
});

test('a number field saves when it is submitted or when it loses focus', async () => {
    const view = await opened();
    const from = inputState(view.render(), 'set-autocompactAt');
    from.set_value('70');
    from.fire('submit', view.cx);
    await settle();
    const hint = inputState(view.render(), 'set-compactHint');
    hint.set_value('55');
    hint.fire('blur', view.cx);
    await settle();
    assert.deepEqual(sets(), [['autocompactAt=70'], ['compactHint=55']]);
    assert.equal(inputState(view.render(), 'set-compactHint').value(), '55');
});

test('a field left as it was saves nothing', async () => {
    const view = await opened();
    inputState(view.render(), 'set-compactHint').fire('blur', view.cx);
    await settle();
    assert.deepEqual(sets(), []);
});

test('choosing the interface language switches the whole mod live', async () => {
    const view = await opened();
    assert.match(text(view.render()), /Interface language/);
    click(byId(view.render(), 'set-locale-es'), view.cx);
    await settle();
    assert.deepEqual(sets(), [['locale=es']]);
    assert.match(text(view.render()), /Idioma de la interfaz/);
    assert.match(text(view.render()), /Ajustes/);
    assert.doesNotMatch(text(view.render()), /Interface language/);
    click(byId(view.render(), 'back'), view.cx);
    assert.match(text(view.render()), /Actualizar todo/);
});

test('Escape leaves the page and Enter does nothing there but commit a field', async () => {
    const view = await opened();
    press(view.render(), 'enter', view.cx);
    assert.ok(hasId(view.render(), 'settings'));
    press(view.render(), 'escape', view.cx);
    assert.ok(hasId(view.render(), 'fleet-list'));
});

test('when the command fails the page says so and offers to try again', async () => {
    failing = true;
    const view = await opened();
    assert.match(text(view.render()), /could not be read/);
    failing = false;
    click(byId(view.render(), 'settings-retry'), view.cx);
    await settle();
    assert.ok(hasId(view.render(), 'setting-locale'));
});

test('a save that fails says so and keeps the page', async () => {
    const view = await opened();
    failing = true;
    click(byId(view.render(), 'set-gitNote'), view.cx);
    await settle();
    assert.match(text(view.render()), /Could not save/);
    assert.ok(hasId(view.render(), 'setting-gitNote'));
});

test('a setting fixed by the environment is shown with its reason and cannot be changed', async () => {
    const locks = { gitNote: environmentName(textOf('TAB_RECAP_GIT_NOTE')) };
    world.execReply = (): { code: number; stdout: string; stderr: string } => ({ code: 0, stdout: JSON.stringify({ locale: { setting: 'auto', effective: 'en' }, settings: JSON.parse(settingsJson(draft, locks)) }), stderr: '' });
    const view = await opened();
    assert.match(text(view.render()), /Set by TAB_RECAP_GIT_NOTE in the environment/);
    assert.throws(() => click(byId(view.render(), 'set-gitNote'), view.cx));
});

test('leaving the settings with the cursor in a field keeps what was typed and gives the keys back', async () => {
    const view = await opened();
    const hint = inputState(view.render(), 'set-compactHint');
    hint.fire('focus', view.cx);
    hint.set_value('61');
    click(byId(view.render(), 'back'), view.cx);
    await settle();
    assert.deepEqual(sets(), [['compactHint=61']]);
    assert.ok(hasId(view.render(), 'fleet-list'));
    press(view.render(), 'down', view.cx);
    assert.ok(dataOf(byId(view.render(), 'row-w1:t3')).calls.some((call) => call.name === 'border_color' && call.args[0] === DARK['accent']));
});

const hasWidth = (view: Mounted, id: string, width: number): boolean => callsOf(byId(view.render(), id), 'w').some((args) => args[0] === width);

test('a number the daemon does not take is said so, and the field goes back to what is stored', async () => {
    const view = await opened();
    const stored = inputState(view.render(), 'set-compactHint').value();
    const hint = inputState(view.render(), 'set-compactHint');
    hint.set_value('99');
    hint.fire('blur', view.cx);
    await settle();
    assert.match(text(view.render()), /Not a valid value/);
    assert.doesNotMatch(text(view.render()), /Saved/);
    assert.equal(inputState(view.render(), 'set-compactHint').value(), stored);
});

test('a failed save puts the stored value back in the field', async () => {
    const view = await opened();
    const stored = inputState(view.render(), 'set-compactHint').value();
    failing = true;
    const hint = inputState(view.render(), 'set-compactHint');
    hint.set_value('50');
    hint.fire('blur', view.cx);
    await settle();
    assert.match(text(view.render()), /Could not save/);
    assert.equal(inputState(view.render(), 'set-compactHint').value(), stored);
});

type Reply = { code: number; stdout: string; stderr: string };

const pending = (): { promise: Promise<Reply>; box: { resolve?: (reply: Reply) => void } } => {
    const box: { resolve?: (reply: Reply) => void } = {};
    const promise = new Promise<Reply>((done) => { box.resolve = done; });
    return { promise, box };
};

test('a save that fails after a later save of the same field succeeded leaves the newer stored value', async () => {
    const view = await opened();
    const answered = world.execReply;
    const slow = pending();
    let held = false;
    world.execReply = (command, argv): { code: number; stdout: string; stderr: string } | null => {
        if (!held && argv[0] === 'settings' && argv[1] === 'set') {
            held = true;
            return slow.promise as unknown as { code: number; stdout: string; stderr: string };
        }
        return answered(command, argv);
    };
    const hint = inputState(view.render(), 'set-compactHint');
    hint.set_value('61');
    hint.fire('blur', view.cx);
    await settle();
    hint.set_value('62');
    hint.fire('blur', view.cx);
    await settle();
    assert.equal(inputState(view.render(), 'set-compactHint').value(), '62');
    slow.box.resolve?.({ code: 1, stdout: '', stderr: 'boom' });
    await settle();
    assert.equal(inputState(view.render(), 'set-compactHint').value(), '62');
});

test('a later save keeps its message for its own full time', async () => {
    const view = await opened();
    click(byId(view.render(), 'set-gitNote'), view.cx);
    await settle();
    view.cx.advance(1500);
    click(byId(view.render(), 'set-herdrEvents'), view.cx);
    await settle();
    view.cx.advance(1500);
    assert.match(text(view.render()), /Saved/);
    view.cx.advance(1100);
    assert.doesNotMatch(text(view.render()), /Saved/);
});

test('a dropdown gets a wide box, a plain number a narrow one', async () => {
    const view = await opened();
    assert.ok(hasWidth(view, 'set-contextWindow', 220));
    assert.ok(hasWidth(view, 'set-compactHint', 100));
});

test('the setting names keep a minimum width so they never collapse', async () => {
    const view = await opened();
    const tree = view.render();
    assert.ok(all(tree, (data) => data.calls.some((call) => call.name === 'min_w' && call.args[0] === 160)).length > 0);
});

interface OldRow { id: string; env: string; kind: string; value: string; options: string[]; locked: boolean; labels?: Record<string, string>; other?: boolean }

function newBody(): object {
    const old = JSON.parse(body()) as { locale: { effective: string }; settings: OldRow[] };
    return { effectiveLocale: old.locale.effective, results: old.settings.map((row) => ({ id: row.id, env: row.env, kind: row.kind, value: row.value, options: row.options, labels: row.labels, isOtherAllowed: row.other === true, isLocked: row.locked, appliesOn: 'now' })) };
}

async function serve(): Promise<FakeApi> {
    const api = await FakeApi.start();
    served.push(api);
    api.advertise();
    api.settingsReply = (method, sent): { status: number; body: unknown } => {
        if (method === 'PATCH') {
            const set = sent as Record<string, string>;
            draft = apply(draft, {}, new Map(Object.entries(set).map(([id, value]): [Text, Text] => [textOf(id), textOf(value)]))).draft;
            return { status: 200, body: { ...newBody(), saved: Object.keys(set), rejected: [], isRewriting: false, isRestartNeeded: false } };
        }
        return { status: 200, body: newBody() };
    };
    return api;
}

const cliSettings = (): number => world.execLog.filter((call) => call.argv[0] === 'settings').length;

test('when the daemon answers, the settings are read and saved over its API and the command never runs', async () => {
    const api = await serve();
    const view = await opened();
    await until(() => hasId(view.render(), 'setting-locale'), 'the rows');
    assert.ok(api.calls.some((call) => call.method === 'GET' && call.path === '/api/v1/settings/'));
    click(byId(view.render(), 'set-gitNote'), view.cx);
    await until(() => api.settingsSent.length === 1, 'the save');
    await settle();
    assert.deepEqual(api.settingsSent, [{ gitNote: 'off' }]);
    assert.equal(draft.gitNote, 'off');
    assert.match(text(view.render()), /Saved/);
    assert.equal(cliSettings(), 0);
    assert.ok(api.calls.every((call) => call.path !== '/api/v1/settings/' || call.auth === api.token));
});

test('a daemon that answers 404 for the route cannot serve the settings, so the command is used', async () => {
    const api = await serve();
    api.settingsReply = null;
    const view = await opened();
    await until(() => hasId(view.render(), 'setting-locale'), 'the rows');
    assert.ok(api.calls.some((call) => call.path === '/api/v1/settings/'));
    assert.ok(cliSettings() >= 1);
    click(byId(view.render(), 'set-gitNote'), view.cx);
    await until(() => sets().length === 1, 'the save');
    await settle();
    assert.deepEqual(sets(), [['gitNote=off']]);
});

test('a daemon that is advertised but down falls back to the command', async () => {
    const api = await serve();
    await api.stop();
    served = [];
    const view = await opened();
    await until(() => hasId(view.render(), 'setting-locale'), 'the rows');
    assert.ok(cliSettings() >= 1);
});

test('the first read shows placeholder rows shaped like the fields and a spinner, not a lone line', async () => {
    const slow = pending();
    world.execReply = (): Reply => slow.promise as unknown as Reply;
    const view = await opened();
    const tree = view.render();
    assert.ok(hasId(tree, 'settings-loading'));
    assert.ok(hasId(tree, 'settings-placeholder-0-0'));
    assert.ok(hasId(tree, 'settings-placeholder-1-2'));
    assert.ok(!hasId(tree, 'setting-locale'));
    assert.match(text(byId(tree, 'settings-status')), /Refreshing/);
    slow.box.resolve?.({ code: 0, stdout: body(), stderr: '' });
    await settle();
    assert.ok(hasId(view.render(), 'setting-locale'));
    assert.ok(!hasId(view.render(), 'settings-placeholder-0-0'));
    assert.doesNotMatch(text(byId(view.render(), 'settings-status')), /Refreshing/);
});

test('the last good body shows at once on the next open, usable, then the fresh read replaces it', async () => {
    const view = await opened();
    assert.ok(world.shared.has('tab-recap.settings'));
    click(byId(view.render(), 'back'), view.cx);
    const answered = world.execReply;
    const slow = pending();
    world.execReply = (): Reply => slow.promise as unknown as Reply;
    click(byId(view.render(), 'gear'), view.cx);
    await settle();
    const tree = view.render();
    assert.ok(hasId(tree, 'setting-gitNote'));
    assert.ok(!hasId(tree, 'settings-placeholder-0-0'));
    assert.match(text(byId(tree, 'settings-status')), /Refreshing/);
    assert.ok(!hasId(tree, 'settings-failed'));
    draft = { ...draft, compactHint: textOf('33') };
    world.execReply = answered;
    slow.box.resolve?.({ code: 0, stdout: body(), stderr: '' });
    await settle();
    assert.equal(inputState(view.render(), 'set-compactHint').value(), '33');
    assert.doesNotMatch(text(byId(view.render(), 'settings-status')), /Refreshing/);
});

test('a window that was closed and reopened starts from the body kept in shared state', async () => {
    await opened();
    const slow = pending();
    world.execReply = (): Reply => slow.promise as unknown as Reply;
    const again = await mount({ role: 'fleet' });
    click(byId(again.render(), 'gear'), again.cx);
    await settle();
    assert.ok(hasId(again.render(), 'setting-locale'));
    assert.ok(!hasId(again.render(), 'settings-loading'));
});

test('with the daemon unreachable and the command failing, the panel says the daemon is not reachable and Retry works', async () => {
    failing = true;
    const view = await opened();
    const tree = view.render();
    assert.ok(hasId(tree, 'settings-failed'));
    assert.match(text(byId(tree, 'settings-failed')), /daemon is not reachable/);
    assert.ok(!hasId(tree, 'settings-placeholder-0-0'));
    assert.match(text(byId(tree, 'settings-status')), /Not updated/);
    failing = false;
    click(byId(tree, 'settings-retry'), view.cx);
    await settle();
    assert.ok(hasId(view.render(), 'setting-locale'));
    assert.ok(!hasId(view.render(), 'settings-failed'));
});

test('when the daemon answers with an error and the command fails too, the panel says the command failed', async () => {
    const api = await serve();
    api.settingsReply = (): { status: number; body: unknown } => ({ status: 500, body: { error: 'broken' } });
    failing = true;
    const view = await opened();
    await until(() => hasId(view.render(), 'settings-failed'), 'the panel');
    assert.match(text(byId(view.render(), 'settings-failed')), /settings command failed/);
    assert.doesNotMatch(text(byId(view.render(), 'settings-failed')), /not reachable/);
});

test('a failed refresh keeps the cached body on screen with a stale warning', async () => {
    const view = await opened();
    click(byId(view.render(), 'back'), view.cx);
    failing = true;
    click(byId(view.render(), 'gear'), view.cx);
    await settle();
    const tree = view.render();
    assert.ok(hasId(tree, 'settings-failed'));
    assert.ok(hasId(tree, 'settings-stale'));
    assert.match(text(byId(tree, 'settings-stale')), /out of date/);
    assert.ok(hasId(tree, 'setting-gitNote'));
});

test('the row being saved shows Saving, then a Saved check that fades after the interval', async () => {
    const view = await opened();
    const answered = world.execReply;
    const slow = pending();
    world.execReply = (command, argv): Reply | null => (argv[1] === 'set' ? slow.promise as unknown as Reply : answered(command, argv));
    click(byId(view.render(), 'set-gitNote'), view.cx);
    await settle();
    assert.match(text(byId(view.render(), 'status-gitNote')), /Saving/);
    assert.match(text(byId(view.render(), 'settings-status')), /Saving/);
    assert.ok(!hasId(view.render(), 'status-herdrEvents'));
    world.execReply = answered;
    draft = apply(draft, {}, new Map<Text, Text>([[textOf('gitNote'), textOf('off')]])).draft;
    slow.box.resolve?.({ code: 0, stdout: body(), stderr: '' });
    await settle();
    assert.match(text(byId(view.render(), 'status-gitNote')), /Saved/);
    assert.ok(iconsOf(byId(view.render(), 'status-gitNote')).some((path) => path.endsWith('done.svg')));
    view.cx.advance(2600);
    assert.ok(!hasId(view.render(), 'status-gitNote'));
    assert.doesNotMatch(text(byId(view.render(), 'settings-status')), /Saved/);
});

test('a save that fails names the field on its row, and Retry resends that value', async () => {
    const view = await opened();
    failing = true;
    click(byId(view.render(), 'set-gitNote'), view.cx);
    await settle();
    assert.match(text(byId(view.render(), 'status-gitNote')), /Could not save Git note/);
    assert.match(text(byId(view.render(), 'settings-status')), /Could not save/);
    failing = false;
    click(byId(view.render(), 'retry-gitNote'), view.cx);
    await settle();
    assert.deepEqual(sets(), [['gitNote=off'], ['gitNote=off']]);
    assert.match(text(byId(view.render(), 'status-gitNote')), /Saved/);
});

test('a rejected value shows the reason on its row and the stored value comes back', async () => {
    const view = await opened();
    const answered = world.execReply;
    world.execReply = (command, argv): Reply | null => {
        if (argv[1] !== 'set') {
            return answered(command, argv);
        }
        return { code: 0, stdout: JSON.stringify({ ...JSON.parse(body()) as object, saved: [], rejected: [{ id: 'compactHint', why: 'locked' }] }), stderr: '' };
    };
    const stored = inputState(view.render(), 'set-compactHint').value();
    const hint = inputState(view.render(), 'set-compactHint');
    hint.set_value('50');
    hint.fire('blur', view.cx);
    await settle();
    assert.match(text(byId(view.render(), 'status-compactHint')), /Set by the environment/);
    assert.equal(inputState(view.render(), 'set-compactHint').value(), stored);
    assert.match(text(byId(view.render(), 'settings-status')), /Not a valid value/);
});

test('a read that answers after a save does not put the old value back', async () => {
    const view = await opened();
    const answered = world.execReply;
    const slow = pending();
    const stale = body();
    world.execReply = (command, argv): Reply | null => (argv.length === 1 && argv[0] === 'settings' ? slow.promise as unknown as Reply : answered(command, argv));
    click(byId(view.render(), 'back'), view.cx);
    click(byId(view.render(), 'gear'), view.cx);
    await settle();
    click(byId(view.render(), 'set-gitNote'), view.cx);
    await settle();
    assert.deepEqual(sets(), [['gitNote=off']]);
    slow.box.resolve?.({ code: 0, stdout: stale, stderr: '' });
    await settle();
    world.execReply = answered;
    click(byId(view.render(), 'set-gitNote'), view.cx);
    await settle();
    assert.deepEqual(sets().at(-1), ['gitNote=on'], 'the toggle still shows the saved value, so the next click turns it back on');
});

const openPick = (view: Mounted, id: string): void => {
    const node = byId(view.render(), `pick-${id}`);
    pressTrigger(node, byId(node, `set-${id}`), view.cx);
    assert.ok(hasId(view.render(), `pick-${id}-list`), `a press on the ${id} field opens its list`);
};

test('a model is a dropdown of the models its agent offers, the empty value named, and a pick saves it', async () => {
    const view = await opened();
    assert.equal(dataOf(byId(view.render(), 'pick-model.codex')).kind, 'Popover');
    assert.ok(!hasId(view.render(), 'pick-model.codex=gpt-6-sol'));
    openPick(view, 'model.codex');
    const list = byId(view.render(), 'pick-model.codex-list');
    assert.match(text(list), /codex default/);
    assert.ok(hasId(list, 'pick-model.codex=gpt-6-sol'));
    assert.ok(hasId(byId(view.render(), 'pick-model.claude'), 'set-model.claude'));
    click(byId(view.render(), 'pick-model.codex=gpt-6-sol'), view.cx);
    await settle();
    assert.deepEqual(sets(), [['model.codex=gpt-6-sol']]);
    assert.ok(!hasId(view.render(), 'pick-model.codex-list'));
    assert.match(text(byId(view.render(), 'set-model.codex')), /gpt-6-sol/);
});

test('the job backends are dropdowns, and the job model list follows the backend picked', async () => {
    const view = await opened();
    openPick(view, 'compactModel');
    assert.match(text(byId(view.render(), 'pick-compactModel-list')), /recap writer/);
    assert.ok(hasId(view.render(), 'pick-compactModel=gpt-6-luna'));
    openPick(view, 'compactBy');
    click(byId(view.render(), 'pick-compactBy=claude'), view.cx);
    await settle();
    assert.deepEqual(sets(), [['compactBy=claude']]);
    openPick(view, 'compactModel');
    assert.ok(hasId(view.render(), 'pick-compactModel=sonnet'));
    assert.ok(!hasId(view.render(), 'pick-compactModel=gpt-6-luna'));
});

test('a backend with no model list offers only its own choice', async () => {
    draft = { ...draft, judge: { ...draft.judge, by: 'off' } };
    const view = await opened();
    openPick(view, 'judgeModel');
    assert.match(text(byId(view.render(), 'pick-judgeModel-list')), /picks its own model/);
    assert.equal(idsOf(byId(view.render(), 'pick-judgeModel-list'), 'pick-judgeModel=').length, 1);
});

test('the compact target and the screen agents are chips that pick several kinds, and all stands alone', async () => {
    const view = await opened();
    assert.match(text(byId(view.render(), 'setting-compactTarget')), /The agent you are in/);
    click(byId(view.render(), 'set-compactTarget-claude'), view.cx);
    await settle();
    click(byId(view.render(), 'set-compactTarget-codex'), view.cx);
    await settle();
    click(byId(view.render(), 'set-compactTarget-all'), view.cx);
    await settle();
    click(byId(view.render(), 'set-screenAgents-gemini'), view.cx);
    await settle();
    assert.deepEqual(sets(), [['compactTarget=claude'], ['compactTarget=claude,codex'], ['compactTarget=all'], ['screenAgents=gemini']]);
    assert.ok(callsOf(byId(view.render(), 'set-screenAgents-gemini'), 'bg').length > 0);
});

test('a value set by hand outside the offered ones shows as Custom and stays until another is picked', async () => {
    draft = { ...draft, models: { ...draft.models, codex: textOf('gpt-old') }, screenAgents: textOf('gemini,mystery') };
    const view = await opened();
    assert.match(text(byId(view.render(), 'set-model.codex')), /Custom: gpt-old/);
    openPick(view, 'model.codex');
    assert.ok(hasId(view.render(), 'pick-model.codex-custom'));
    click(byId(view.render(), 'pick-model.codex-custom'), view.cx);
    await settle();
    assert.deepEqual(sets(), []);
    assert.match(text(byId(view.render(), 'setting-screenAgents')), /Custom: mystery/);
});

test('Other… opens a free field for the recap language, and the typed name saves', async () => {
    const view = await opened();
    assert.match(text(byId(view.render(), 'set-recapLanguage')), /same as interface/);
    openPick(view, 'recapLanguage');
    assert.match(text(byId(view.render(), 'pick-recapLanguage-list')), /French/);
    click(byId(view.render(), 'pick-recapLanguage-other'), view.cx);
    const typed = inputState(view.render(), 'other-recapLanguage');
    typed.set_value('Basque');
    typed.fire('submit', view.cx);
    await settle();
    assert.deepEqual(sets(), [['recapLanguage=Basque']]);
    assert.match(text(byId(view.render(), 'set-recapLanguage')), /Custom: Basque/);
});

test('the context window offers sizes, found at runtime first', async () => {
    const view = await opened();
    assert.match(text(byId(view.render(), 'set-contextWindow')), /found at runtime/);
    openPick(view, 'contextWindow');
    click(byId(view.render(), 'pick-contextWindow=400000'), view.cx);
    await settle();
    assert.deepEqual(sets(), [['contextWindow=400000']]);
});
