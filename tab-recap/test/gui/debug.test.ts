import { test } from 'node:test';
import assert from 'node:assert/strict';
import { APP_HOME, reset, world } from './support/herdr.ts';
import { loadGui, settle } from './support/register.ts';

interface CopyLog {
    enabled: boolean;
    changed(event: string, data: object): void;
    close(): Promise<void>;
}

interface Module {
    readonly DebugSession: new () => { open(role: string): CopyLog | null };
}

const flag = `${APP_HOME}/tab-recap-debug.on`;

test.beforeEach(reset);

test('diagnostics read the flag once and checks skip the flag and file entirely', async () => {
    const { DebugSession } = await loadGui<Module>('debug.js');
    const session = new DebugSession();
    world.checking = true;
    assert.equal(session.open('column'), null);
    assert.deepEqual(world.fileReads, []);
    world.checking = false;
    const column = session.open('column');
    const chip = session.open('chip');
    assert.ok(column && chip);
    await column.close();
    await chip.close();
    assert.deepEqual(world.fileReads, [flag]);
    assert.equal(world.files.size, 0);
});

test('diagnostics reread the expected file after a conflicting write and log changes once', async () => {
    const { DebugSession } = await loadGui<Module>('debug.js');
    world.files.set(flag, '');
    const session = new DebugSession();
    const column = session.open('column');
    assert.ok(column);
    await settle();
    assert.equal(column.enabled, true);
    const path = [...world.files.keys()].find((key) => key.endsWith('.log'));
    assert.ok(path);
    world.files.set(path, 'outside edit\n');
    column.changed('render', { tab: 'example' });
    column.changed('render', { tab: 'example' });
    await column.close();
    assert.ok(world.fileReads.includes(path));
    const log = world.files.get(path);
    assert.ok(log);
    assert.equal(log.match(/"event":"render"/g)?.length, 1);
    assert.match(log, /"event":"init"/);
    assert.match(log, /"event":"close"/);
});

test('diagnostics distinguish overlay copies and a column hidden in its layout', async () => {
    const { copyPlace } = await loadGui<{ copyPlace: (role: string) => object }>('copy-place.js');
    const root = { id: 'work', name: 'Main', children: [
        { id: 'tab-recap-column', hidden: true, content: { mod: 'tab-recap', props: { role: 'column' } } },
    ] };
    world.layout = root;
    world.props = { role: 'column' };
    world.window = { visible: true, active: true };
    assert.deepEqual(copyPlace('column'), {
        props: { role: 'column' }, layout: { id: 'work', name: 'Main' },
        window: { visible: true, active: true }, overlay: null, placement: null, shown: false,
    });
    world.props = { role: 'column', overlay: 'preview' };
    assert.deepEqual(copyPlace('column'), {
        props: { role: 'column', overlay: 'preview' }, layout: { id: 'work', name: 'Main' },
        window: { visible: true, active: true }, overlay: 'preview', placement: null, shown: true,
    });
});
