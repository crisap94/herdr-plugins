import { test } from 'node:test';
import { environmentName } from '@stateforge-labs/session-ledger';
import { textOf } from '@stateforge-labs/session-ledger';
import type { Directory } from '@stateforge-labs/session-ledger';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runDesktopInThread } from '#test/support/cli-thread.ts';
import { databaseFile, openStoreAt } from '#src/adapters/db/database.ts';
import { apply, modelBackends, settingIds, settingsOf } from '#src/daemon/desktop-settings-model.ts';
import { changes, draftFrom, FIELDS, initial, ROWS } from '#src/recap/application/setup-keys.ts';
import type { Draft } from '#src/recap/application/setup-keys.ts';

const models = { claude: textOf(''), codex: textOf('gpt-6-luna'), opencode: textOf(''), antigravity: textOf(''), custom: textOf(''), endpoint: textOf('') };
const draft: Draft = draftFrom({ backend: 'codex', models }, { locale: undefined, recapLanguage: undefined });
const byId = (id: string): ReturnType<typeof settingsOf>[number] | undefined => settingsOf(draft, {}).find((each) => each.id === id);

test('the desktop list is the terminal list: every field of every row, the model of each backend that has one', () => {
    const expected = FIELDS.flatMap((field) => (field === 'model' ? modelBackends.map((id) => `model.${id}`) : [field]));
    assert.deepEqual([...settingIds], expected);
    assert.deepEqual(settingsOf(draft, {}).map((each) => each.id), expected);
    assert.equal(ROWS.length, 19);
    assert.ok(modelBackends.length > 0);
});

test('choices list the values the terminal choice list cycles through, the current one among them', () => {
    const locale = byId('locale');
    assert.deepEqual([locale?.kind, locale?.options, locale?.value], ['choice', ['auto', 'en', 'es'], 'auto']);
    const harness = byId('harness');
    assert.equal(harness?.value, 'codex');
    assert.ok(harness.options.includes(textOf('codex')) && harness.options.includes(textOf('auto')));
    assert.deepEqual(byId('gitNote')?.options, ['on', 'off']);
});

test('numbers carry the value the terminal shows, the language is a choice with other, and a model is its own choice', () => {
    assert.equal(byId('compactHint')?.kind, 'number');
    assert.deepEqual([byId('recapLanguage')?.kind, byId('recapLanguage')?.other], ['choice', 'yes']);
    assert.equal(byId('model.codex')?.kind, 'choice');
    assert.equal(byId('model.codex')?.value, 'gpt-6-luna');
    assert.equal(byId('model.codex')?.env, 'TAB_RECAP_MODEL_CODEX');
});

test('applying a value goes through the terminal keep functions and the same change set', () => {
    const applied = apply(draft, {}, new Map([[textOf('locale'), textOf('es')], [textOf('compactHint'), textOf('55')], [textOf('model.codex'), textOf('gpt-6-sol')]]));
    assert.deepEqual(applied.rejected, []);
    const written = changes({ ...initial(draft, {}), draft: applied.draft });
    assert.deepEqual([...written].toSorted((a, b) => a[0].localeCompare(b[0])), [['TAB_RECAP_COMPACT_HINT', '55'], ['TAB_RECAP_LOCALE', 'es'], ['TAB_RECAP_MODEL_CODEX', 'gpt-6-sol']]);
});

test('an unknown field, a value outside the choices and a locked field are rejected, the rest still applies', () => {
    const applied = apply(draft, { gitNote: environmentName(textOf('TAB_RECAP_GIT_NOTE')) }, new Map([[textOf('nope'), textOf('x')], [textOf('locale'), textOf('fr')], [textOf('gitNote'), textOf('off')], [textOf('effort'), textOf('high')]]));
    assert.deepEqual(applied.rejected.map((each) => [each.id, each.why]), [['nope', 'unknown'], ['locale', 'invalid'], ['gitNote', 'locked']]);
    assert.equal(applied.draft.effort, 'high');
    assert.equal(applied.draft.gitNote, 'on');
});

async function desktop(args: string[], home: string): Promise<{ status: number; out: string }> {
    const done = await runDesktopInThread(args, {
            ...process.env as Record<string, string>, TAB_RECAP_STATE: join(home, 'desktop'), HERDR_PLUGIN_STATE_DIR: '', HERDR_PLUGIN_CONFIG_DIR: home, TAB_RECAP_LOCALE: '', TAB_RECAP_RECAP_LANG: '', LANG: 'en_US.UTF-8',
            HOME: join(home, 'home'), XDG_CONFIG_HOME: join(home, 'xdg', 'config'), XDG_STATE_HOME: join(home, 'xdg', 'state'), XDG_DATA_HOME: join(home, 'xdg', 'data'), XDG_CACHE_HOME: join(home, 'xdg', 'cache'), XDG_RUNTIME_DIR: join(home, 'xdg', 'run'),
            HERDR_SOCKET_PATH: join(home, 'no-herdr.sock'), HERDR_SOCKET: join(home, 'no-herdr.sock'), HC_SOCKET: join(home, 'no-hc.sock'), TAB_RECAP_SCOPE: 'off', TAB_RECAP_ROOT: '', TAB_RECAP_GUI_DIR: '',
    });
    return { status: done.status, out: done.stdout };
}

async function inFolder(run: (home: string) => Promise<void>): Promise<void> {
    const home = mkdtempSync(join(tmpdir(), 'tab-recap-settings-'));
    try {
        const owner = openStoreAt(databaseFile(home as Directory));
        if (owner.kind === 'ready') {
            owner.close();
        }
        await run(home);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
}

test('the settings word prints the list as JSON with the language in effect', async () => {
    await inFolder(async (home) => {
        const done = await desktop(['settings'], home);
        assert.equal(done.status, 0);
        const body = JSON.parse(done.out) as { locale: { setting: string; effective: string }; settings: { id: string }[] };
        assert.deepEqual(body.locale, { setting: 'auto', effective: 'en' });
        assert.deepEqual(body.settings.map((each) => each.id), [...settingIds]);
    });
});

test('settings set writes config.env through the terminal writer and reports the new state', async () => {
    await inFolder(async (home) => {
        writeFileSync(join(home, 'config.env'), 'TAB_RECAP_BACKEND=codex\n# kept\n');
        const done = await desktop(['settings', 'set', 'locale=es', 'effort=high'], home);
        assert.equal(done.status, 0);
        const body = JSON.parse(done.out) as { locale: { setting: string; effective: string }; saved: string[]; rejected: unknown[]; rewrites: string };
        assert.deepEqual([body.locale.setting, body.locale.effective, body.saved.toSorted((a, b) => a.localeCompare(b)), body.rejected], ['es', 'es', ['TAB_RECAP_EFFORT', 'TAB_RECAP_LOCALE'], []]);
        assert.match(body.rewrites, /reinicia el daemon/u);
        const file = readFileSync(join(home, 'config.env'), 'utf8');
        assert.match(file, /^TAB_RECAP_BACKEND=codex$/m);
        assert.match(file, /^# kept$/m);
        assert.match(file, /^TAB_RECAP_LOCALE=es$/m);
        assert.match(file, /^TAB_RECAP_EFFORT=high$/m);
    });
});

test('settings set with a bad word or an unknown field fails and writes nothing', async () => {
    await inFolder(async (home) => {
        assert.equal((await desktop(['settings', 'set'], home)).status, 2);
        assert.equal((await desktop(['settings', 'set', 'novalue'], home)).status, 2);
        assert.equal((await desktop(['settings', 'set', 'nope=1'], home)).status, 1);
        assert.throws(() => readFileSync(join(home, 'config.env'), 'utf8'));
    });
});

test('settings set refuses a misspelled model, says why and writes nothing', async () => {
    await inFolder(async (home) => {
        const done = await desktop(['settings', 'set', 'model.claude=sonet'], home);
        assert.equal(done.status, 1);
        const body = JSON.parse(done.out) as { rejected: { id: string; why: string }[]; saved: string[] };
        assert.deepEqual([body.rejected, body.saved], [[{ id: 'model.claude', why: 'invalid' }], []]);
        assert.throws(() => readFileSync(join(home, 'config.env'), 'utf8'));
    });
});
