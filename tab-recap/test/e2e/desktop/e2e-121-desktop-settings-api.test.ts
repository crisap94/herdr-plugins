import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { desktopSettings, readSettings } from '#src/daemon/desktop-settings.ts';
import { call, json, startRig, type Rig } from '#test/desktop-api-support.ts';
import { textOf, type Text } from '@stateforge-labs/session-ledger';
import { OpencodeModelLister } from '#src/adapters/capability/model-lists.ts';
import { homeOf, modelListFileIn, startModelRefresh } from '#src/daemon/model-lists.ts';
import type { ProcessOptions, ProcessOutcome } from '#src/ports/process-control.ts';
import type { Timers } from '#src/ports/timers.ts';
import { fsPathOf, type FsPath } from '#src/recap/domain/fs-path.ts';

let rig: Rig;
let config: string;
let state: string;
let codexFile: string;
let saved: string | undefined;

const KEYS = ['HERDR_PLUGIN_CONFIG_DIR', 'TAB_RECAP_LOCALE', 'TAB_RECAP_RECAP_LANG', 'TAB_RECAP_GIT_NOTE', 'TAB_RECAP_EFFORT', 'TAB_RECAP_STATE', 'TAB_RECAP_CODEX_MODELS', 'TAB_RECAP_MODEL_CODEX', 'TAB_RECAP_MODEL_CLAUDE', 'TAB_RECAP_COMPACT_BY', 'TAB_RECAP_COMPACT_MODEL', 'TAB_RECAP_COMPACT_TARGET', 'TAB_RECAP_SCREEN_AGENTS', 'TAB_RECAP_COMPACT_HINT', 'TAB_RECAP_AUTOCOMPACT_AT', 'TAB_RECAP_CONTEXT_WINDOW'] as const;
const IDENTITY = 'owner-identity-must-not-leak';
const CODEX_CACHE = { fetched_at: 'now', identity: { email: IDENTITY }, models: [
    { slug: 'gpt-fixture-sol', display_name: 'GPT Fixture Sol', visibility: 'list', priority: 1 },
    { slug: 'gpt-fixture-hidden', display_name: 'Hidden', visibility: 'hide', priority: 2 },
    { slug: 'gpt-fixture-luna', visibility: 'list', priority: 3 },
    { slug: 'gpt-fixture-unmarked', display_name: 'Unmarked', priority: 4 },
] };
const kept: Record<string, string | undefined> = {};
const envFile = (): string => (existsSync(join(config, 'config.env')) ? readFileSync(join(config, 'config.env'), 'utf8') : '');
const put = (body: string, token?: string | null): ReturnType<typeof call> => call(rig, 'PUT', '/v1/settings', { body, ...(token === undefined ? {} : { token }) });

before(async () => {
    for (const key of KEYS) { kept[key] = process.env[key]; delete process.env[key]; }
    config = mkdtempSync(join(tmpdir(), 'e2e-121-config-'));
    process.env['HERDR_PLUGIN_CONFIG_DIR'] = config;
    saved = process.env['HERDR_PLUGIN_CONFIG_DIR'];
    state = mkdtempSync(join(tmpdir(), 'e2e-121-state-'));
    process.env['TAB_RECAP_STATE'] = state;
    codexFile = join(state, 'codex-models.json');
    writeFileSync(codexFile, JSON.stringify(CODEX_CACHE));
    process.env['TAB_RECAP_CODEX_MODELS'] = codexFile;
    rig = await startRig({ settings: desktopSettings });
});

after(() => {
    rig.api.close();
    for (const key of KEYS) {
        if (kept[key] === undefined) { delete process.env[key]; } else { process.env[key] = kept[key]; }
    }
    rmSync(config, { recursive: true, force: true });
    rmSync(state, { recursive: true, force: true });
});

interface Row { readonly id: string; readonly kind: string; readonly value: string; readonly options: readonly string[]; readonly locked: boolean; readonly labels?: Readonly<Record<string, string>>; readonly other?: boolean }
interface Body { readonly settings: readonly Row[]; readonly saved?: readonly string[]; readonly rejected?: readonly { id: string; why: string }[] }

const read = async (): Promise<{ body: Body; text: string }> => { const reply = await call(rig, 'GET', '/v1/settings'); return { body: json(reply) as Body, text: reply.text }; };
const rowOf = (body: Body, id: string): Row => { const row = body.settings.find((each) => each.id === id); assert.ok(row, id); return row; };
const save = async (set: Readonly<Record<string, string>>): Promise<Body> => json(await put(JSON.stringify({ set }))) as Body;

const runner = (stdout: string, code = 0) => (_command: FsPath, _args: readonly Text[], _options: ProcessOptions): Promise<ProcessOutcome> =>
    Promise.resolve({ code: code as ProcessOutcome['code'], stdout: textOf(stdout), stderr: textOf(code === 0 ? '' : 'no opencode'), ending: 'finished' });

const firing: Timers = { after: (_wait, fire) => { fire(); return () => undefined; }, sleep: () => Promise.resolve(), every: () => () => undefined };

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
    assert.deepEqual(body.rejected.map((each) => [each.id, each.why]), [['gitNote', 'invalid'], ['nope', 'unknown']]);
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

test('a model is a choice of the models its agent offers: claude aliases, codex from its own cache without the hidden ones or anything else of the file', { timeout: 30_000 }, async () => {
    const { body, text } = await read();
    const claude = rowOf(body, 'model.claude');
    assert.equal(claude.kind, 'choice');
    assert.deepEqual(claude.options, ['', 'haiku', 'sonnet', 'opus', 'fable']);
    const codex = rowOf(body, 'model.codex');
    assert.deepEqual(codex.options, ['', 'gpt-fixture-sol', 'gpt-fixture-luna']);
    assert.deepEqual(codex.labels, { '': 'codex default', 'gpt-fixture-sol': 'GPT Fixture Sol' });
    assert.ok(!text.includes(IDENTITY));
    assert.ok(!text.includes('gpt-fixture-hidden'));
    assert.ok(!text.includes('gpt-fixture-unmarked'));
});

test('with no codex cache, or one that cannot be read, the codex list falls back to a fixed one', { timeout: 30_000 }, async () => {
    renameSync(codexFile, `${codexFile}.away`);
    try {
        assert.ok(rowOf((await read()).body, 'model.codex').options.includes('gpt-6-luna'));
        writeFileSync(codexFile, '{ not json');
        assert.ok(rowOf((await read()).body, 'model.codex').options.includes('gpt-6-luna'));
    } finally {
        renameSync(`${codexFile}.away`, codexFile);
    }
});

test('the opencode list is what the daemon last read from opencode models, kept in the state dir, with a fixed one before that', { timeout: 30_000 }, async () => {
    assert.ok(rowOf((await read()).body, 'model.opencode').options.includes('anthropic/claude-sonnet-4-5'));
    const logged: string[] = [];
    const failing = new OpencodeModelLister(fsPathOf(state), runner('', 1));
    startModelRefresh(firing, failing, modelListFileIn(fsPathOf(state)), (line) => { logged.push(line); })();
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    assert.ok(!existsSync(join(state, 'opencode-models.json')));
    const listing = 'opencode models\nanthropic/claude-sonnet-9\nopenrouter/qwen/qwen3-coder\n\nnot a model line\nanthropic/claude-sonnet-9\n';
    startModelRefresh(firing, new OpencodeModelLister(fsPathOf(state), runner(listing)), modelListFileIn(fsPathOf(state)), (line) => { logged.push(line); })();
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    assert.deepEqual(JSON.parse(readFileSync(join(state, 'opencode-models.json'), 'utf8')), { models: ['anthropic/claude-sonnet-9', 'openrouter/qwen/qwen3-coder'] });
    assert.deepEqual(rowOf((await read()).body, 'model.opencode').options, ['', 'anthropic/claude-sonnet-9', 'openrouter/qwen/qwen3-coder']);
    assert.match(logged.join('\n'), /not refreshed \(failed\)[\s\S]*2 kept/u);
});

test('a typo in a model is refused as invalid and nothing is written', { timeout: 30_000 }, async () => {
    const written = envFile();
    const body = await save({ 'model.claude': 'sonet' });
    assert.deepEqual(body.rejected, [{ id: 'model.claude', why: 'invalid' }]);
    assert.deepEqual(body.saved, []);
    assert.equal(envFile(), written);
});

test('the job model list follows the job backend, and a save that changes the backend answers with the new list', { timeout: 30_000 }, async () => {
    const recap = rowOf((await read()).body, 'compactModel');
    assert.equal(recap.labels?.[''], "the recap writer's model");
    const body = await save({ compactModel: 'opus', compactBy: 'claude' });
    assert.deepEqual(body.rejected, []);
    const model = rowOf(body, 'compactModel');
    assert.deepEqual([model.value, model.options], ['opus', ['', 'haiku', 'sonnet', 'opus', 'fable']]);
    const off = await save({ compactBy: 'off' });
    assert.deepEqual([rowOf(off, 'compactModel').value, rowOf(off, 'compactModel').options], ['', ['']]);
    assert.equal(rowOf(off, 'compactModel').labels?.[''], 'this backend picks its own model');
    assert.deepEqual((await save({ compactModel: 'opus' })).rejected, [{ id: 'compactModel', why: 'invalid' }]);
    await save({ compactBy: 'recap' });
});

test('a value set by hand outside the list is still shown, and saving it unchanged is not an error', { timeout: 30_000 }, async () => {
    appendFileSync(join(config, 'config.env'), '\nTAB_RECAP_MODEL_CODEX=gpt-by-hand\n');
    const row = rowOf((await read()).body, 'model.codex');
    assert.equal(row.value, 'gpt-by-hand');
    assert.ok(!row.options.includes('gpt-by-hand'));
    const body = await save({ 'model.codex': 'gpt-by-hand', effort: 'low' });
    assert.deepEqual(body.rejected, []);
    assert.equal(rowOf(body, 'model.codex').value, 'gpt-by-hand');
});

test('the compact target and the screen agents are multi picks, and a misspelled kind is refused', { timeout: 30_000 }, async () => {
    const target = rowOf((await read()).body, 'compactTarget');
    assert.deepEqual([target.kind, target.options.slice(0, 2)], ['multi', ['focused', 'all']]);
    assert.ok(target.options.includes('claude') && target.labels?.['focused'] !== undefined);
    const body = await save({ compactTarget: 'claude,codex', screenAgents: 'gemini,qwen' });
    assert.deepEqual(body.rejected, []);
    assert.deepEqual([rowOf(body, 'compactTarget').value, rowOf(body, 'screenAgents').value], ['claude,codex', 'gemini,qwen']);
    assert.deepEqual((await save({ compactTarget: 'claude,cdex', screenAgents: 'gemni' })).rejected, [{ id: 'compactTarget', why: 'invalid' }, { id: 'screenAgents', why: 'invalid' }]);
    assert.equal(rowOf((await read()).body, 'compactTarget').value, 'claude,codex');
});

test('the shares take 10 to 95 (the hint also off), the window and the language take a preset or, as other, a free value', { timeout: 30_000 }, async () => {
    const shares = await save({ compactHint: '99', autocompactAt: '5' });
    assert.deepEqual(shares.rejected, [{ id: 'compactHint', why: 'invalid' }, { id: 'autocompactAt', why: 'invalid' }]);
    assert.deepEqual((await save({ compactHint: 'off', autocompactAt: '80' })).rejected, []);
    const window = rowOf((await read()).body, 'contextWindow');
    assert.deepEqual([window.kind, window.options, window.other, window.labels?.['']], ['choice', ['', '200000', '400000', '1000000'], true, 'found at runtime']);
    assert.deepEqual((await save({ contextWindow: 'big' })).rejected, [{ id: 'contextWindow', why: 'invalid' }]);
    const free = await save({ contextWindow: '300000', recapLanguage: 'Basque' });
    assert.deepEqual(free.rejected, []);
    assert.deepEqual([rowOf(free, 'contextWindow').value, rowOf(free, 'recapLanguage').value], ['300000', 'Basque']);
});

test('the labels speak the language in effect', { timeout: 30_000 }, async () => {
    const body = await save({ locale: 'es' });
    assert.match(rowOf(body, 'recapLanguage').labels?.['ui'] ?? '', /igual que la interfaz/u);
    assert.equal(rowOf(body, 'model.codex').labels?.[''], 'predeterminado de codex');
    await save({ locale: 'auto' });
});

test('an empty or blank HOME falls back to the real home folder for the Codex model cache', () => {
    assert.equal(homeOf({ HOME: '' }), fsPathOf(homedir()));
    assert.equal(homeOf({ HOME: '   ' }), fsPathOf(homedir()));
    assert.equal(homeOf({ HOME: '/home/someone' }), fsPathOf('/home/someone'));
});
