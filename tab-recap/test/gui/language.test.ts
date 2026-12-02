import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fleet } from './support/fixture.ts';
import { reset, world } from './support/herdr.ts';
import { mount } from './support/mount.ts';
import { loadGui, settle } from './support/register.ts';
import { text } from './support/tree.ts';

const answer = (setting: string): void => {
    world.execReply = (_command, argv): { code: number; stdout: string; stderr: string } | null => (argv[0] === 'settings'
        ? { code: 0, stdout: JSON.stringify({ locale: { setting, effective: setting === 'auto' ? (world.env.get('LANG')?.startsWith('es') ? 'es' : 'en') : setting }, settings: [] }), stderr: '' }
        : null);
};

test.beforeEach(() => { reset(); fleet(); });

test('with no language anywhere the mod is English', async () => {
    const view = await mount({ role: 'fleet' });
    await settle();
    assert.match(text(view.render()), /Refresh all/);
});

test('tab-recap set to es makes the mod Spanish whatever the system says', async () => {
    world.env.set('LANG', 'en_US.UTF-8');
    answer('es');
    const view = await mount({ role: 'fleet' });
    await settle();
    assert.match(text(view.render()), /Actualizar todo/);
    assert.doesNotMatch(text(view.render()), /Refresh all/);
});

test('tab-recap set to en keeps English on a Spanish system', async () => {
    world.env.set('LANG', 'es_ES.UTF-8');
    answer('en');
    const view = await mount({ role: 'fleet' });
    await settle();
    assert.match(text(view.render()), /Refresh all/);
});

test('auto follows a system language starting with es', async () => {
    world.env.set('LANG', 'es_CO.UTF-8');
    answer('auto');
    const view = await mount({ role: 'fleet' });
    await settle();
    assert.match(text(view.render()), /Actualizar todo/);
});

test('auto on an English or unknown system stays English', async () => {
    world.env.set('LANG', 'fr_FR.UTF-8');
    answer('auto');
    const view = await mount({ role: 'fleet' });
    await settle();
    assert.match(text(view.render()), /Refresh all/);
});

test('when the command is not installed the system language still decides', async () => {
    world.env.set('LANG', 'es_ES.UTF-8');
    const view = await mount({ role: 'chip' });
    await settle();
    assert.match(text(view.render()), /trabajando/);
});

const reply = (setting: string, effective: string): void => {
    world.execReply = (_command, argv): { code: number; stdout: string; stderr: string } | null => (argv[0] === 'settings'
        ? { code: 0, stdout: JSON.stringify({ locale: { setting, effective }, settings: [] }), stderr: '' }
        : null);
};

test('auto follows the language the daemon says is in use, not only LANG', async () => {
    world.env.set('LANG', 'en_US.UTF-8');
    reply('auto', 'es');
    const view = await mount({ role: 'fleet' });
    await settle();
    assert.match(text(view.render()), /Actualizar todo/);
});

test('a language changed outside the mod reaches it on the next start', async () => {
    world.shared.set('tab-recap.lang', 'en');
    reply('es', 'es');
    const view = await mount({ role: 'fleet' });
    await settle();
    assert.match(text(view.render()), /Actualizar todo/);
});

test('a saved language stays when the command cannot be reached', async () => {
    world.shared.set('tab-recap.lang', 'es');
    const view = await mount({ role: 'fleet' });
    await settle();
    assert.match(text(view.render()), /Actualizar todo/);
});

test('every backend option the daemon offers has a label in both languages', async () => {
    const { MESSAGES } = await loadGui<{ MESSAGES: Record<string, { optionLabels: Record<string, string> }> }>('catalog.js');
    for (const lang of ['en', 'es']) {
        for (const value of ['custom', 'jev']) {
            assert.ok(MESSAGES[lang]?.optionLabels[value], `${lang} ${value}`);
        }
    }
});

test('the daemon is asked for its language once however many mods start', async () => {
    reply('es', 'es');
    await mount({ role: 'chip' });
    await mount({ role: 'fleet' });
    await mount({ role: 'compact' });
    await settle();
    assert.equal(world.execLog.filter((call) => call.argv[0] === 'settings').length, 1);
});
