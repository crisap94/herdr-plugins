import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { keepOffOwnersState, ownSwappedEnvironment } from '#test/support/own-state.ts';

const HOME = '/home/someone';

test("the test preload moves a state or config folder under the owner's herdr folders to a fresh temp folder", () => {
    const env: NodeJS.ProcessEnv = { TAB_RECAP_STATE: join(HOME, '.local', 'state', 'herdr', 'tab-recap'), HERDR_PLUGIN_STATE_DIR: join(HOME, '.local', 'state', 'herdr'), HERDR_PLUGIN_CONFIG_DIR: join(HOME, '.config', 'herdr', 'plugins', 'config') };
    keepOffOwnersState(env, HOME);
    for (const key of ['TAB_RECAP_STATE', 'HERDR_PLUGIN_STATE_DIR', 'HERDR_PLUGIN_CONFIG_DIR']) {
        assert.doesNotMatch(env[key] ?? '', /^\/home\/someone/, key);
        assert.match(env[key] ?? '', /tab-recap-test-/, key);
    }
});

test('the test preload keeps a scratch state folder, and gives an unset config folder a fresh one', () => {
    const env: NodeJS.ProcessEnv = { TAB_RECAP_STATE: '/scratch/state', HERDR_PLUGIN_STATE_DIR: join(HOME, '.local', 'state', 'herdr-other') };
    keepOffOwnersState(env, HOME);
    assert.equal(env['TAB_RECAP_STATE'], '/scratch/state');
    assert.equal(env['HERDR_PLUGIN_STATE_DIR'], join(HOME, '.local', 'state', 'herdr-other'));
    assert.match(env['HERDR_PLUGIN_CONFIG_DIR'] ?? '', /tab-recap-test-config-/);
});

test("the test preload gives an unset state folder a fresh one when HOME is the owner's", () => {
    const env: NodeJS.ProcessEnv = { HOME };
    keepOffOwnersState(env, HOME);
    assert.match(env['HERDR_PLUGIN_STATE_DIR'] ?? '', /tab-recap-test-state-/);
    assert.match(env['HERDR_PLUGIN_CONFIG_DIR'] ?? '', /tab-recap-test-config-/);
});

test("the test preload leaves unset folders to a test's own HOME", () => {
    const env: NodeJS.ProcessEnv = { HOME: '/scratch/home' };
    keepOffOwnersState(env, HOME);
    assert.equal(env['HERDR_PLUGIN_STATE_DIR'], undefined);
    assert.equal(env['HERDR_PLUGIN_CONFIG_DIR'], undefined);
});

test("an in-process command refuses an environment without its own HOME", () => {
    assert.throws(() => { ownSwappedEnvironment({}); }, /own HOME/);
    assert.throws(() => { ownSwappedEnvironment({ HOME: homedir() }); }, /own HOME/);
    const env: NodeJS.ProcessEnv = { HOME: '/scratch/home', TAB_RECAP_STATE: join(homedir(), '.local', 'state', 'herdr', 'x') };
    ownSwappedEnvironment(env);
    assert.match(env['TAB_RECAP_STATE'] ?? '', /tab-recap-test-state-/);
});
