import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fleet } from './support/fixture.ts';
import { command, reset, world } from './support/herdr.ts';
import { dataOf } from './support/kit.ts';
import { mount } from './support/mount.ts';
import { settle, storage } from './support/register.ts';
import { byId, callsOf, click, find, hasId, inputState, keyOn, mouseAt, press, sizeChange, text } from './support/tree.ts';

const SIZE_KEY = 'tab-recap.size';
const WINDOW_KEY = 'tab-recap.window';
const HANDOFF_KEY = 'tab-recap.handoff';
const END_KEY = 'tab-recap.resize-end';
const SHOP = 'w1:t1';
const BASE = { mod: 'tab-recap', kind: 'window', key: 'tab-recap', keep: true };
const DEFAULT = { ...BASE, width: 780, height: 620 };
const GRIP = { x: 764, y: 604, width: 16, height: 16 };
const PRESS = { x: 772, y: 612 };
const SAME = { width: 780, height: 620 };
const RESTORE = { scene: 'brief', sel: SHOP, view: 'timeline', filter: ['blocked'], tlSec: ['needs'], openDecs: [], q: 'shop', tq: 'build' };

const catcherProps = (more: Record<string, unknown> = {}): Record<string, unknown> => ({
    role: 'resize', overlay: 'overlay-9', press: PRESS, bounds: GRIP, from: SAME, measured: SAME, restore: RESTORE, owner: 'overlay-1', ...more,
});

const lastSpec = (): Record<string, unknown> => world.overlays.at(-1)?.spec ?? {};
const propsOf = (spec: Record<string, unknown>): Record<string, unknown> => {
    const value = spec['props'];
    return typeof value === 'object' && value !== null ? { ...value } : {};
};
const move = (root: object, x: number, y: number, cx: Parameters<typeof mouseAt>[3]): void => { mouseAt(root, 'on_mouse_move', { position: { x, y } }, cx); };
const rootOf = (view: { render(): object }): object => byId(view.render(), 'tab-recap');

test.beforeEach(() => { reset(); storage.map.clear(); fleet(); });

test('the grip is a child of the window root in the fleet, the brief and the settings page', async () => {
    const view = await mount({ role: 'fleet', overlay: 'overlay-1' });
    assert.ok(dataOf(rootOf(view)).children.some((child) => typeof child === 'object' && dataOf(child).id === 'resize-grip'));
    click(byId(view.render(), 'row-w1:t1'), view.cx);
    assert.ok(hasId(view.render(), 'resize-grip'));
    click(byId(view.render(), 'gear'), view.cx);
    await settle();
    assert.ok(hasId(view.render(), 'settings'));
    assert.ok(hasId(view.render(), 'resize-grip'));
});

test('a grip press stops the window drag and opens the transparent catcher without a key', async () => {
    const view = await mount({ role: 'fleet', overlay: 'overlay-1' });
    sizeChange(rootOf(view), 780, 620, view.cx);
    const stops = view.cx.stops;
    mouseAt(byId(view.render(), 'resize-grip'), 'on_mouse_down', { position: PRESS, bounds: GRIP }, view.cx);
    assert.equal(view.cx.stops, stops + 1);
    assert.equal(world.overlays.length, 1);
    const spec = lastSpec();
    assert.deepEqual({ ...spec, props: undefined }, { mod: 'tab-recap', kind: 'window', frame: 'none', width: 1, height: 1, at: { x: 0, y: 0 }, props: undefined });
    assert.equal('key' in spec, false);
    assert.equal('keep' in spec, false);
    assert.deepEqual({ ...propsOf(spec), restore: undefined }, { role: 'resize', press: PRESS, bounds: GRIP, from: SAME, measured: SAME, restore: undefined, owner: 'overlay-1' });
    assert.deepEqual(world.closed, []);
});

test('a drag reopens the same key at the new size and keeps the scene, the view, the filters and the searches', async () => {
    const view = await mount({ role: 'brief', tab: SHOP, overlay: 'overlay-1' });
    click(byId(view.render(), 'view-timeline'), view.cx);
    click(byId(view.render(), 'sec-needs'), view.cx);
    inputState(view.render(), 'tq').set_value('build');
    mouseAt(byId(view.render(), 'resize-grip'), 'on_mouse_down', { position: PRESS, bounds: GRIP }, view.cx);
    const given = propsOf(lastSpec());
    assert.deepEqual(given['restore'], { scene: 'brief', sel: SHOP, view: 'timeline', filter: [], tlSec: ['needs'], openDecs: [], q: '', tq: 'build' });
    reset();
    fleet();
    const catcher = await mount({ ...given, overlay: 'overlay-9' });
    const tree = catcher.render();
    sizeChange(tree, 1600, 1000, catcher.cx);
    move(tree, 872, 652, catcher.cx);
    mouseAt(tree, 'on_mouse_up', { position: { x: 872, y: 652 } }, catcher.cx);
    assert.deepEqual(world.shared.get(SIZE_KEY), { width: 880, height: 660 });
    assert.equal(world.shared.get(HANDOFF_KEY), 'overlay-1');
    assert.deepEqual(lastSpec(), { ...BASE, width: 880, height: 660, props: { role: 'brief', tab: SHOP, restore: given['restore'] } });
    assert.deepEqual(world.closed, ['overlay-9']);
});

test('the new window reads the restore: scene, view, filters and both searches come back', async () => {
    const restore = { scene: 'brief', sel: SHOP, view: 'timeline', filter: ['blocked'], tlSec: ['needs'], openDecs: [], q: 'shop', tq: 'build' };
    const view = await mount({ role: 'brief', tab: SHOP, restore });
    const tree = view.render();
    assert.ok(hasId(tree, 'bin-0'));
    assert.equal(inputState(tree, 'tq').value(), 'build');
    assert.equal(callsOf(byId(tree, 'sec-needs'), 'bg').length > 0, true);
    const fleetView = await mount({ role: 'fleet', restore: { scene: 'fleet', sel: 'w1:t2', view: 'brief', filter: [], tlSec: [], openDecs: [], q: 'bl', tq: '' } });
    assert.equal(inputState(fleetView.render(), 'q').value(), 'bl');
    const prefs = await mount({ role: 'fleet', restore: { scene: 'settings', sel: SHOP, view: 'brief', filter: [], tlSec: [], openDecs: [], q: '', tq: '' } });
    await settle();
    assert.ok(hasId(prefs.render(), 'settings'));
    assert.ok(world.execLog.some((call) => call.argv[0] === 'settings'));
});

test('on a zoomed app the drag is divided by the measured scale', async () => {
    const catcher = await mount(catcherProps({ measured: { width: 975, height: 775 }, bounds: { x: 959, y: 759, width: 16, height: 16 } }));
    const tree = catcher.render();
    sizeChange(tree, 2400, 1500, catcher.cx);
    move(tree, PRESS.x + 125, PRESS.y + 75, catcher.cx);
    mouseAt(tree, 'on_mouse_up', { position: { x: PRESS.x + 125, y: PRESS.y + 75 } }, catcher.cx);
    assert.deepEqual(world.shared.get(SIZE_KEY), { width: 880, height: 680 });
});

test('a drag cannot go below 520 by 380 or past the app window, and never sends a value of 1 or less', async () => {
    const small = await mount(catcherProps());
    sizeChange(small.render(), 1600, 1000, small.cx);
    mouseAt(small.render(), 'on_mouse_up', { position: { x: 0, y: 0 } }, small.cx);
    assert.deepEqual(world.shared.get(SIZE_KEY), { width: 520, height: 380 });
    reset();
    fleet();
    const wide = await mount(catcherProps({ bounds: { x: 1000, y: 700, width: 16, height: 16 } }));
    sizeChange(wide.render(), 1600, 1000, wide.cx);
    mouseAt(wide.render(), 'on_mouse_up', { position: { x: 5000, y: 5000 } }, wide.cx);
    const stored = world.shared.get(SIZE_KEY);
    assert.deepEqual(stored, { width: 1600 - (1016 - 780), height: 1000 - (716 - 620) });
    for (const spec of world.overlays.map((one) => one.spec)) {
        assert.ok(Number(spec['width']) > 1 && Number(spec['height']) > 1);
    }
});

test('a release without movement opens no window and leaves the size alone', async () => {
    const catcher = await mount(catcherProps());
    mouseAt(catcher.render(), 'on_mouse_up', { position: { x: PRESS.x + 3, y: PRESS.y + 4 } }, catcher.cx);
    assert.deepEqual(world.closed, ['overlay-9']);
    assert.deepEqual(world.overlays, []);
    assert.equal(world.shared.has(SIZE_KEY), false);
});

test('the catcher never sticks: Esc, a later press, 15 seconds and a release the window saw each end it', async () => {
    const esc = await mount(catcherProps());
    keyOn(esc.render(), 'escape', esc.cx);
    assert.deepEqual(world.closed, ['overlay-9']);
    esc.cx.advance(30_000);
    mouseAt(esc.render(), 'on_mouse_up', { position: { x: 900, y: 700 } }, esc.cx);
    assert.deepEqual(world.closed, ['overlay-9']);
    assert.deepEqual(world.overlays, []);

    reset();
    fleet();
    const later = await mount(catcherProps());
    move(later.render(), 900, 700, later.cx);
    mouseAt(later.render(), 'on_mouse_down', { position: { x: 900, y: 700 } }, later.cx);
    assert.equal(later.cx.stops, 1);
    assert.deepEqual(world.shared.get(SIZE_KEY), { width: 908, height: 708 });
    assert.deepEqual(world.closed, ['overlay-9']);

    reset();
    fleet();
    const timed = await mount(catcherProps());
    timed.cx.advance(14_000);
    assert.deepEqual(world.closed, []);
    timed.cx.advance(1_000);
    assert.deepEqual(world.closed, ['overlay-9']);
    assert.deepEqual(world.overlays, []);
    timed.cx.advance(60_000);
    assert.deepEqual(world.closed, ['overlay-9']);
});

test('a release seen by the recap window ends the catcher at that point', async () => {
    const window = await mount({ role: 'fleet', overlay: 'overlay-1' });
    sizeChange(rootOf(window), 780, 620, window.cx);
    mouseAt(byId(window.render(), 'resize-grip'), 'on_mouse_down', { position: PRESS, bounds: GRIP }, window.cx);
    const given = propsOf(lastSpec());
    const catcher = await mount({ ...given, overlay: 'overlay-9' });
    sizeChange(catcher.render(), 1600, 1000, catcher.cx);
    const writes = world.sharedWrites;
    mouseAt(rootOf(window), 'on_mouse_up', { position: { x: 872, y: 672 } }, window.cx);
    mouseAt(rootOf(window), 'on_mouse_up', { position: { x: 900, y: 700 } }, window.cx);
    assert.equal(world.sharedWrites, writes + 1);
    assert.deepEqual(world.shared.get(END_KEY), { x: 872, y: 672, n: 1 });
    catcher.cx.advance(100);
    assert.deepEqual(world.shared.get(SIZE_KEY), { width: 880, height: 680 });
    assert.deepEqual(world.closed, ['overlay-9']);
    catcher.cx.advance(5_000);
    assert.equal(world.overlays.length, 2);
});

test('a double-click on the grip clears the stored size and reopens at the default with the state kept', async () => {
    world.shared.set(SIZE_KEY, { width: 900, height: 700 });
    const view = await mount({ role: 'fleet', overlay: 'overlay-1' });
    mouseAt(byId(view.render(), 'resize-grip'), 'on_mouse_down', { position: PRESS, bounds: GRIP, click_count: 2 }, view.cx);
    assert.equal(world.shared.get(SIZE_KEY), null);
    assert.deepEqual(lastSpec(), { ...DEFAULT, props: { role: 'fleet', restore: { scene: 'fleet', sel: SHOP, view: 'brief', filter: [], tlSec: [], openDecs: [], q: '', tq: '' } } });
    assert.equal(world.overlays.length, 1);
    assert.equal(world.shared.get(HANDOFF_KEY), 'overlay-1');
});

test('every opening site uses the stored size', async () => {
    world.shared.set(SIZE_KEY, { width: 900, height: 700 });
    const chip = await mount({ role: 'chip' });
    click(find(chip.render(), (data) => data.id === 'tab-recap-chip'), chip.cx);
    world.focusedTab = 'w1:t2';
    command('brief');
    await settle();
    command('fleet');
    await settle();
    world.panes = [{ pane: 'w1:p1', tab: 'w1:t1', terminal: 'w1:p1', title: 'claude', status: 'blocked' }];
    const strip = await mount({ role: 'strip', pane: 'w1:p1' });
    click(strip.render(), strip.cx);
    const specs = world.overlays.map((one) => one.spec);
    assert.equal(specs.length, 4);
    for (const spec of specs) {
        assert.deepEqual({ w: spec['width'], h: spec['height'], key: spec['key'], keep: spec['keep'] }, { w: 900, h: 700, key: 'tab-recap', keep: true });
    }
});

test('a corrupt stored size falls back to 780 by 620, a small one is raised to the minimum and a share is kept', async () => {
    const widthOf = async (value: unknown): Promise<unknown[]> => {
        reset();
        fleet();
        world.shared.set(SIZE_KEY, value);
        const chip = await mount({ role: 'chip' });
        click(find(chip.render(), (data) => data.id === 'tab-recap-chip'), chip.cx);
        return [lastSpec()['width'], lastSpec()['height']];
    };
    for (const bad of ['x', 300, null, { width: 'a', height: 5 }, { width: Number.NaN, height: 700 }, { width: 0.1, height: 0.1 }, { width: 900 }, { width: -5, height: 700 }]) {
        assert.deepEqual(await widthOf(bad), [780, 620], JSON.stringify(bad));
    }
    assert.deepEqual(await widthOf({ width: 300, height: 100 }), [520, 380]);
    assert.deepEqual(await widthOf({ width: 0.85, height: 0.85 }), [0.85, 0.85]);
    assert.deepEqual(await widthOf({ width: 900.4, height: 700.6 }), [900, 701]);
});

test('the window publishes its id, and the chip closes the window that is open after a resize', async () => {
    const old = await mount({ role: 'fleet', overlay: 'overlay-1' });
    assert.equal(world.shared.get(WINDOW_KEY), 'overlay-1');
    const chip = await mount({ role: 'chip' });
    const body = (): object => find(chip.render(), (data) => data.id === 'tab-recap-chip');
    const fresh = await mount({ role: 'fleet', overlay: 'overlay-2' });
    world.props = { overlay: 'overlay-1' };
    await old.close();
    assert.equal(world.shared.get(WINDOW_KEY), 'overlay-2');
    click(body(), chip.cx);
    assert.deepEqual(world.closed, ['overlay-2']);
    assert.equal(world.overlays.length, 0);
    click(body(), chip.cx);
    assert.equal(world.overlays.length, 1);
    world.shared.set(WINDOW_KEY, 'overlay-2');
    world.props = { overlay: 'overlay-2' };
    await fresh.close();
    assert.equal(world.shared.get(WINDOW_KEY), null);
    click(body(), chip.cx);
    assert.equal(world.overlays.length, 2);
});

test('a window that hands over to its resized copy keeps the open marker', async () => {
    const rm = (): number => world.execLog.filter((call) => call.command === 'rm').length;
    const plain = await mount({ role: 'brief', tab: SHOP, overlay: 'overlay-1' });
    await plain.close();
    assert.equal(rm(), 1);
    reset();
    fleet();
    const handed = await mount({ role: 'brief', tab: SHOP, overlay: 'overlay-1' });
    world.shared.set(HANDOFF_KEY, 'overlay-1');
    await handed.close();
    assert.equal(rm(), 0);
    assert.equal(world.shared.get(HANDOFF_KEY), null);
});

test('the size keys step through the presets and reset, and are ignored while typing and in settings', async () => {
    const view = await mount({ role: 'fleet', overlay: 'overlay-1' });
    press(view.render(), '=', view.cx);
    assert.deepEqual(world.shared.get(SIZE_KEY), { width: 0.85, height: 0.85 });
    assert.equal(lastSpec()['width'], 0.85);
    press(view.render(), '-', view.cx);
    assert.deepEqual(world.shared.get(SIZE_KEY), { width: 780, height: 620 });
    press(view.render(), '-', view.cx);
    assert.deepEqual(world.shared.get(SIZE_KEY), { width: 560, height: 420 });
    assert.deepEqual([lastSpec()['width'], lastSpec()['height']], [560, 420]);
    press(view.render(), '-', view.cx);
    assert.equal(world.overlays.length, 3);
    press(view.render(), '0', view.cx);
    assert.equal(world.shared.get(SIZE_KEY), null);
    assert.deepEqual([lastSpec()['width'], lastSpec()['height']], [780, 620]);
    assert.equal(world.overlays.length, 4);
    press(view.render(), '0', view.cx);
    assert.equal(world.overlays.length, 4);
    press(view.render(), '=', view.cx, { control: true });
    assert.equal(world.overlays.length, 4);
    inputState(view.render(), 'q').fire('focus', view.cx);
    press(view.render(), '=', view.cx);
    assert.equal(world.overlays.length, 4);
    inputState(view.render(), 'q').fire('blur', view.cx);
    click(byId(view.render(), 'gear'), view.cx);
    press(view.render(), '=', view.cx);
    assert.equal(world.overlays.length, 4);
});

test('stepping bigger from a dragged size goes to the next preset that is larger', async () => {
    world.shared.set(SIZE_KEY, { width: 900, height: 700 });
    const view = await mount({ role: 'fleet', overlay: 'overlay-1' });
    sizeChange(rootOf(view), 900, 700, view.cx);
    press(view.render(), '=', view.cx);
    assert.deepEqual(world.shared.get(SIZE_KEY), { width: 0.85, height: 0.85 });
    world.shared.set(SIZE_KEY, { width: 900, height: 700 });
    press(view.render(), '-', view.cx);
    assert.deepEqual(world.shared.get(SIZE_KEY), { width: 780, height: 620 });
});

test('the footer lists the size keys', async () => {
    const view = await mount({ role: 'fleet' });
    assert.match(text(view.render()), /- = 0 size/);
});

test('a narrow window drops the crumb and the position so the view switch and the gear stay, and a stacked brief is used', async () => {
    const view = await mount({ role: 'brief', tab: SHOP });
    assert.match(text(view.render()), /3 of 4/);
    sizeChange(rootOf(view), 560, 600, view.cx);
    const tree = view.render();
    assert.doesNotMatch(text(tree), /3 of 4/);
    assert.doesNotMatch(text(tree), /work \//);
    for (const id of ['view-brief', 'view-story', 'view-timeline', 'view-session', 'gear', 'back']) assert.ok(hasId(tree, id), id);
    assert.ok(view.cx.notifies > 0);
    sizeChange(rootOf(view), 900, 600, view.cx);
    assert.match(text(view.render()), /3 of 4/);
});

test('a short window lets the timeline scroll instead of clipping it', async () => {
    const view = await mount({ role: 'brief', tab: SHOP });
    click(byId(view.render(), 'view-timeline'), view.cx);
    assert.equal(callsOf(byId(view.render(), 'body'), 'overflow_y_hidden').length, 1);
    sizeChange(rootOf(view), 780, 400, view.cx);
    const body = byId(view.render(), 'body');
    assert.equal(callsOf(body, 'overflow_y_hidden').length, 0);
    assert.equal(callsOf(body, 'overflow_y_scrollbar').length, 1);
});
