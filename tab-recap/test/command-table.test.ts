import { textOf, type Text } from '@stateforge-labs/session-ledger';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '#test/support/cli-in-process.ts';
import { SLOT_TABLE } from '#src/daemon/slot-table.ts';
import { COMMAND_SLOTS, COMMAND_TABLE, listedWords, SLOT_LOADERS, slotDefault, slottedCommand } from '../bin/command-table.ts';

const BUILT_IN = 'show|compact|handoff|configure|start|startup|ensure|stop|toggle|status|column|columns|refresh|backend|rollback|eval|autocompact|import-sessions';

const defaults = (on: readonly string[]) => async (slot: string): Promise<boolean> => on.includes(slot);
const keys = (values: Readonly<Record<string, string>>) => (key: string): Text | undefined => (values[key] === undefined ? undefined : textOf(values[key]));

async function cli(args: readonly string[], settings: Readonly<Record<string, string>>): Promise<{ status: number; out: string; err: string }> {
    const home = mkdtempSync(join(tmpdir(), 'tab-recap-command-table-'));
    try {
        const done = await runCli(args, { env: { PATH: process.env['PATH'] ?? '', HOME: home, HERDR_PLUGIN_CONFIG_DIR: home, TAB_RECAP_STATE: home, TAB_RECAP_LOCALE: 'en', TAB_RECAP_HOOKS: '', TAB_RECAP_VIEW_SERVER: '', ...settings } });
        return { status: done.status, out: done.stdout, err: done.stderr };
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
}

test('the command table and the slot map name the same words, none of them a built-in word', () => {
    assert.deepEqual(Object.keys(COMMAND_TABLE).toSorted(), ['hooks', 'mcp', 'pane']);
    assert.deepEqual(Object.keys(COMMAND_SLOTS).toSorted(), Object.keys(COMMAND_TABLE).toSorted());
    assert.deepEqual(COMMAND_SLOTS['hooks'], { slot: 'hooks', key: 'TAB_RECAP_HOOKS' });
    assert.deepEqual(COMMAND_SLOTS['mcp'], { slot: 'agent', key: 'TAB_RECAP_AGENT_TOOLS' });
    assert.deepEqual(COMMAND_SLOTS['pane'], { slot: 'view', key: 'TAB_RECAP_VIEW_SERVER' });
    for (const word of Object.keys(COMMAND_TABLE)) assert.ok(!BUILT_IN.split('|').includes(word), word);
});

test('a slotted word runs its stub with the arguments after it; any other word is not slotted', async () => {
    assert.equal(slottedCommand(undefined, []), undefined);
    assert.equal(slottedCommand('status', []), undefined);
    assert.equal(slottedCommand('toString', []), undefined);
    const hooks = slottedCommand('hooks', ['install']);
    assert.ok(hooks !== undefined);
    assert.equal(typeof (await COMMAND_TABLE['pane']?.())?.run, 'function');
});

test('a word is listed while its key is on, hidden while it is off, and follows the slot default while it is unset', async () => {
    assert.deepEqual(await listedWords(keys({}), defaults([])), []);
    assert.deepEqual(await listedWords(keys({}), defaults(['hooks', 'view'])), ['hooks', 'pane']);
    assert.deepEqual(await listedWords(keys({ TAB_RECAP_HOOKS: 'on' }), defaults([])), ['hooks']);
    assert.deepEqual(await listedWords(keys({ TAB_RECAP_VIEW_SERVER: 'on' }), defaults([])), ['pane']);
    assert.deepEqual(await listedWords(keys({ TAB_RECAP_AGENT_TOOLS: 'on' }), defaults([])), ['mcp']);
    assert.deepEqual(await listedWords(keys({}), defaults(['agent'])), ['mcp']);
    assert.deepEqual(await listedWords(keys({ TAB_RECAP_HOOKS: 'off' }), defaults(['hooks'])), []);
    assert.deepEqual(await listedWords(keys({ TAB_RECAP_HOOKS: 'yes' }), defaults([])), []);
    assert.deepEqual(await listedWords(keys({ TAB_RECAP_HOOKS: 'yes' }), defaults(['hooks'])), ['hooks']);
});

test('a slot decides its default by its defaultOn export; an unknown or broken slot counts as off', async () => {
    const loaders = {
        hooks: (): Promise<unknown> => Promise.resolve({ defaultOn: 'on' }),
        view: (): Promise<unknown> => Promise.resolve({ defaultOn: 'off' }),
        roll: (): Promise<unknown> => Promise.resolve({ defaultOn: 'true' }),
        timing: (): Promise<unknown> => Promise.reject(new Error('a broken slot')),
        bare: (): Promise<unknown> => Promise.resolve(null),
    };
    assert.equal(await slotDefault('hooks', loaders), true);
    assert.equal(await slotDefault('view', loaders), false);
    assert.equal(await slotDefault('roll', loaders), false);
    assert.equal(await slotDefault('timing', loaders), false);
    assert.equal(await slotDefault('bare', loaders), false);
    assert.equal(await slotDefault('telemetry', loaders), false);
    assert.equal(await slotDefault('toString', loaders), false);
});

test('the slot loaders name every slot of the daemon, and the words\' slots are among them', async () => {
    assert.deepEqual(Object.keys(SLOT_LOADERS).toSorted(), SLOT_TABLE.map((entry) => entry.name).toSorted());
    for (const { slot } of Object.values(COMMAND_SLOTS)) assert.ok(Object.hasOwn(SLOT_LOADERS, slot), slot);
    for (const entry of SLOT_TABLE) assert.equal(await slotDefault(entry.name), entry.defaultOn === 'on', entry.name);
});

test('with every slot key off the usage text lists the built-in words only, as before', async () => {
    const done = await cli(['--help'], { TAB_RECAP_HOOKS: 'off', TAB_RECAP_VIEW_SERVER: 'off' });
    assert.equal(done.status, 0, done.err);
    assert.equal(done.out, `USAGE: tab-recap ${BUILT_IN} [-h|--help]\n`);
});

test('the usage text lists hooks while TAB_RECAP_HOOKS is on or unset and pane while TAB_RECAP_VIEW_SERVER is on', async () => {
    assert.equal((await cli(['--help'], {})).out, `USAGE: tab-recap ${BUILT_IN}|hooks|pane [-h|--help]\n`);
    assert.equal((await cli(['--help'], { TAB_RECAP_HOOKS: 'on' })).out, `USAGE: tab-recap ${BUILT_IN}|hooks|pane [-h|--help]\n`);
    assert.equal((await cli(['--help'], { TAB_RECAP_HOOKS: 'off', TAB_RECAP_VIEW_SERVER: 'on' })).out, `USAGE: tab-recap ${BUILT_IN}|pane [-h|--help]\n`);
    assert.equal((await cli(['--help'], { TAB_RECAP_HOOKS: 'off' })).out, `USAGE: tab-recap ${BUILT_IN}|pane [-h|--help]\n`);
    assert.equal((await cli(['--help'], { TAB_RECAP_HOOKS: 'off', TAB_RECAP_VIEW_SERVER: 'off' })).out, `USAGE: tab-recap ${BUILT_IN} [-h|--help]\n`);
});

test('the hooks, mcp and pane words exist while their keys are off: each says not available and exits 3', async () => {
    for (const word of ['hooks', 'mcp', 'pane']) {
        const done = await cli([word, 'install', '--help'], { TAB_RECAP_HOOKS: 'off', TAB_RECAP_VIEW_SERVER: 'off', TAB_RECAP_AGENT_TOOLS: 'off' });
        assert.equal(done.status, 3, `${word}: ${done.err}`);
        assert.equal(done.err, `tab-recap: 3 — ${word}: not available\n`);
        assert.equal(done.out, '');
    }
});

test('the usage text lists mcp only while TAB_RECAP_AGENT_TOOLS is on', async () => {
    assert.equal((await cli(['--help'], { TAB_RECAP_AGENT_TOOLS: 'on' })).out, `USAGE: tab-recap ${BUILT_IN}|hooks|mcp|pane [-h|--help]\n`);
    assert.equal((await cli(['--help'], { TAB_RECAP_AGENT_TOOLS: 'off' })).out, `USAGE: tab-recap ${BUILT_IN}|hooks|pane [-h|--help]\n`);
});

test('an unknown word still exits 2 with the usage text', async () => {
    const done = await cli(['no-such-word'], {});
    assert.equal(done.status, 2);
    assert.match(done.err, /USAGE: tab-recap /);
});
