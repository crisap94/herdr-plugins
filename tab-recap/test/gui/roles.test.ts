import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build, docPath, fleet, install, live, setStage, stageRecord, patchDoc, patchRow } from './support/fixture.ts';
import { DARK, GUI_DIR, NOW, command, holdFileRead, reset, touch, world, type Reply } from './support/herdr.ts';
import { dataOf } from './support/kit.ts';
import { mount, type Mounted } from './support/mount.ts';
import { settle, storage } from './support/register.ts';
import { byId, callsOf, click, find, hasId, iconsOf, text, walk } from './support/tree.ts';

const ICON = 'mods/tab-recap/icons/';
const WINDOW = { mod: 'tab-recap', kind: 'window', key: 'tab-recap', width: 780, height: 620, keep: true };

let epoch = 0;
const stamp = (): void => { patchRow('w1:t1', (row) => { row['at'] = NOW + (epoch += 100); }); };

test.beforeEach(() => { reset(); storage.map.clear(); fleet(); });

test('the chip counts blocked and working tabs and shows the worst status shape', async () => {
    const view = await mount({ role: 'chip' });
    const tree = view.render();
    assert.match(text(tree), /1 needs you/);
    assert.match(text(tree), /1 working/);
    assert.equal(iconsOf(tree)[0], `${ICON}blocked.svg`);
});

test('the chip pulses a red ring only while something is blocked', async () => {
    const view = await mount({ role: 'chip' });
    assert.ok(find(view.render(), (data) => data.calls.some((call) => call.name === 'loop')));
    world.spaces = [{ id: 's', name: 'w', tabs: [{ id: 'w1:t2', name: 'blog', status: 'working' }] }];
    const calm = view.render();
    assert.equal(iconsOf(calm)[0], `${ICON}working.svg`);
    assert.equal(callsOf(calm, 'loop').length, 0);
});

test('a chip click opens the fleet window and a second click closes it', async () => {
    const view = await mount({ role: 'chip' });
    const body = (): object => find(view.render(), (data) => data.id === 'tab-recap-chip');
    click(body(), view.cx);
    assert.deepEqual(world.overlays.map((one) => one.spec), [{ ...WINDOW, props: { role: 'fleet' } }]);
    world.shared.set('tab-recap.window', 'overlay-1');
    click(body(), view.cx);
    assert.deepEqual(world.closed, ['overlay-1']);
    click(body(), view.cx);
    assert.equal(world.overlays.length, 2);
});

test('a window that was closed from inside does not wedge the chip', async () => {
    const view = await mount({ role: 'chip' });
    const body = (): object => find(view.render(), (data) => data.id === 'tab-recap-chip');
    click(body(), view.cx);
    world.shared.set('tab-recap.window', 'overlay-1');
    world.failClose = true;
    click(body(), view.cx);
    world.failClose = false;
    assert.equal(world.overlays.length, 2);
    world.shared.set('tab-recap.window', 'overlay-2');
    click(body(), view.cx);
    assert.deepEqual(world.closed, ['overlay-2']);
    assert.equal(world.overlays.length, 2);
});

test('the fleet command from a key toggles the window', async () => {
    const view = await mount({ role: 'chip' });
    command('fleet');
    await settle();
    assert.equal(world.overlays.length, 1);
    assert.ok(view.cx.notifies > 0);
    world.shared.set('tab-recap.window', 'overlay-1');
    command('fleet');
    await settle();
    assert.deepEqual(world.closed, ['overlay-1']);
});

test('the brief command opens the focused tab, and does nothing without a focused tab', async () => {
    await mount({ role: 'chip' });
    command('brief');
    await settle();
    assert.equal(world.overlays.length, 0);
    reset();
    fleet();
    await mount({ role: 'chip' });
    world.focusedTab = 'w1:t2';
    command('brief');
    await settle();
    assert.deepEqual(world.overlays.map((one) => one.spec), [{ ...WINDOW, props: { role: 'brief', tab: 'w1:t2' } }]);
});

test('the chip publishes the index rows to the strips, and only when they changed', async () => {
    const view = await mount({ role: 'chip' });
    const rows = world.shared.get('tab-recap.rows');
    assert.ok(Array.isArray(rows));
    assert.equal(rows.length, 4);
    const writes = world.sharedWrites;
    view.cx.advance(15_000);
    await settle();
    assert.equal(world.sharedWrites, writes);
    patchRow('w1:t2', (row) => { row['headline'] = 'something new'; });
    touch();
    await settle();
    assert.equal(world.sharedWrites, writes + 1);
});

test('the chip reloads when the folder changes and polls as a fallback', async () => {
    const view = await mount({ role: 'chip' });
    assert.match(text(view.render()), /1 working/);
    assert.ok(view.cx.intervals().includes(15_000));
});

const STRIP = { role: 'strip', pane: 'w1:p1' };
const agentPane = { pane: 'w1:p1', tab: 'w1:t1', terminal: 'w1:p1', title: 'claude', status: 'blocked' };
const COLUMN = { id: 'tab-recap-column', content: { mod: 'tab-recap', props: { role: 'column' } } };
const INDEX = `${GUI_DIR}/index.json`;

function assertEmptyChip(chip: Mounted): void {
    const { kind, calls, children } = dataOf(chip.render());
    assert.equal(kind, 'div');
    assert.deepEqual(calls, []);
    assert.deepEqual(children, []);
}

test('the column follows panes and tabs, reloads through the chip and opens the shown tab in Brief', async () => {
    world.layout = { children: [COLUMN] };
    world.panes = [agentPane, { pane: 'w1:p2', tab: 'w1:t1', terminal: 'w1:p2', title: 'worker', status: 'working' },
        { pane: 'w1:p3', tab: 'w1:t2', terminal: 'w1:p3', title: 'writer', status: 'working' }];
    world.focusedTab = 'w1:t1';
    world.focusedPane = 'w1:p1';
    const chip = await mount({ role: 'chip' });
    const column = await mount({ role: 'column' });
    chip.render();
    await settle();
    const first = column.render();
    assert.match(text(first), /50%/);
    assert.match(text(byId(first, 'column-header')), /1 needs you 1 working/);
    const need = byId(first, 'column-needs');
    assert.match(text(need), /Which effort should the curator default to/);
    assert.ok(walk(need).some((node) => callsOf(node, 'text_color').some((args) => args[0] === DARK['blocked'])));
    assert.equal(walk(first).filter((node) => callsOf(node, 'overflow_y_scrollbar').length > 0).length, 1);
    assert.deepEqual(column.cx.intervals(), []);
    assert.equal(world.watchWaiters.length, 1);

    world.focusedPane = 'w1:p2';
    chip.render();
    await settle();
    assert.match(text(column.render()), /20%/);
    world.focusedTab = 'w1:t2';
    world.focusedPane = 'w1:p3';
    assert.doesNotMatch(text(column.render()), /Which effort/);
    chip.render();
    await settle();
    assert.match(text(column.render()), /Drafting posts/);
    patchDoc('w1:t2', (doc) => { doc['tasks'] = [{ id: 't1', sections: { now: ['Reviewing drafts'] } }]; });
    touch();
    await settle();
    const updated = column.render();
    assert.match(text(updated), /Reviewing drafts/);
    click(byId(updated, 'column-now'), column.cx);
    click(byId(updated, 'column-header'), column.cx);
    assert.deepEqual(world.overlays.map((one) => one.spec), Array.from({ length: 2 }, () => ({ ...WINDOW, props: { role: 'brief', tab: 'w1:t2' } })));
    await column.close();
    await chip.close();
});

test('the column tracks the standalone recap by terminal when herdr has no index row for the focused tab', async () => {
    const tab = 'tb4c3';
    const terminal = 't6c';
    const standalone = `hc:${terminal}`;
    const lane = { pane: terminal, status: 'working' };
    const standaloneView = build({ tab: standalone, lanes: [lane], facts: [{ id: 'plain', section: 'now', text: 'Working from plain hc', minutesAgo: 5 }] });
    const fallback = build({ tab: 'tb-other', lanes: [lane], facts: [] });
    install([fallback, standaloneView]);
    live([{ id: tab, name: 'App tab', status: 'working' }]);
    world.layout = { children: [COLUMN] };
    world.panes = [{ ...lane, tab, terminal, title: 'Claude' }];
    world.focusedTab = tab;
    world.focusedPane = terminal;
    const chip = await mount({ role: 'chip' });
    const column = await mount({ role: 'column' });
    try {
        const first = column.render();
        assert.match(text(first), /Working from plain hc/);
        assert.ok(world.fileReads.includes(docPath(standalone)));
        assert.ok(!world.fileReads.includes(docPath(tab)));
        click(byId(first, 'column-now'), column.cx);
        assert.deepEqual(world.overlays.at(-1)?.spec, { ...WINDOW, props: { role: 'brief', tab: standalone } });

        const filed = build({ tab, lanes: [lane], facts: [{ id: 'filed', section: 'now', text: 'Working in the app tab', minutesAgo: 5 }] });
        install([standaloneView, filed]);
        touch();
        await settle();
        assert.match(text(column.render()), /Working in the app tab/);
        assert.ok(world.fileReads.includes(docPath(tab)));
    } finally {
        await column.close();
        await chip.close();
    }
});

test('the column follows each terminal when filed and standalone agents share a live app tab', async () => {
    const tab = 'tb4c3';
    const standalone = 'hc:t6c';
    const plainLane = { pane: 't6c', status: 'working' };
    const filedLane = { pane: 't8', status: 'working' };
    install([
        build({ tab, lanes: [filedLane], facts: [{ id: 'filed', section: 'now', text: 'Filed agent work', minutesAgo: 5 }] }),
        build({ tab: standalone, lanes: [plainLane], facts: [{ id: 'plain', section: 'now', text: 'Plain agent work', minutesAgo: 5 }] }),
    ]);
    live([{ id: tab, name: 'App tab', status: 'working' }]);
    world.layout = { children: [COLUMN] };
    world.panes = [plainLane, filedLane].map(({ pane, status }) => ({ pane, status, tab, terminal: pane, title: 'Claude' }));
    world.focusedTab = tab;
    world.focusedPane = plainLane.pane;
    const chip = await mount({ role: 'chip' });
    const column = await mount({ role: 'column' });
    try {
        assert.match(text(column.render()), /Plain agent work/);
        assert.ok(world.fileReads.includes(docPath(standalone)));
        world.focusedPane = filedLane.pane;
        chip.render();
        await settle();
        assert.match(text(column.render()), /Filed agent work/);
        assert.ok(world.fileReads.includes(docPath(tab)));
    } finally {
        await column.close();
        await chip.close();
    }
});

test('the column distinguishes missing and invalid recaps, untracked agents and unavailable indexes', async () => {
    world.layout = { children: [COLUMN] };
    world.panes = [agentPane];
    world.focusedTab = agentPane.tab;
    world.focusedPane = agentPane.pane;
    patchRow(agentPane.tab, (row) => { row['recapAt'] = null; });
    world.files.delete(docPath(agentPane.tab));
    const chip = await mount({ role: 'chip' });
    const column = await mount({ role: 'column' });
    chip.render();
    await settle();
    assert.match(text(column.render()), /No recap yet/);

    world.files.set(docPath(agentPane.tab), '{');
    touch();
    await settle();
    assert.match(text(column.render()), /The recap file could not be read/);

    world.files.set(docPath(agentPane.tab), '{"version":3}');
    touch();
    await settle();
    assert.match(text(column.render()), /This mod is older than the daemon/);

    world.files.set(INDEX, JSON.stringify({ version: 1, tabs: [] }));
    touch();
    await settle();
    assert.match(text(column.render()), /tab-recap does not follow this agent on this machine/);

    world.files.set(INDEX, '{}');
    touch();
    await settle();
    assert.match(text(column.render()), /The recap daemon is not running/);

    world.files.delete(INDEX);
    touch();
    await settle();
    assert.match(text(column.render()), /The recap daemon is not running/);
    await column.close();
    await chip.close();
});

test('a failed startup reaches the column even with a readable file index', async () => {
    world.layout = { children: [COLUMN] };
    world.panes = [agentPane];
    world.focusedTab = agentPane.tab;
    world.focusedPane = agentPane.pane;
    world.files.set(INDEX, JSON.stringify({ version: 1, tabs: [] }));
    world.execReply = (_name, args): Reply | null => args[0] === 'ensure' ? { code: 1, stdout: '', stderr: '' } : null;
    const chip = await mount({ role: 'chip' });
    const column = await mount({ role: 'column' });
    chip.render();
    await settle();
    assert.match(text(column.render()), /The recap daemon is not running/);
    await column.close();
    await chip.close();
});

test('the chip renders nothing with the column shown and keeps handling commands in both states', async () => {
    world.layout = { children: [COLUMN] };
    const chip = await mount({ role: 'chip' });
    assertEmptyChip(chip);
    command('fleet');
    await settle();
    assert.deepEqual(world.overlays.map((one) => one.spec), [{ ...WINDOW, props: { role: 'fleet' } }]);
    command('column');
    await settle();
    world.layout = { children: [{ ...COLUMN, hidden: true }] };
    assert.ok(hasId(chip.render(), 'tab-recap-chip'));
    command('column');
    await settle();
    assert.deepEqual(world.runLog, Array.from({ length: 2 }, () => ({ name: 'layout.toggle', args: { id: COLUMN.id } })));
    world.layout = { children: [COLUMN] };
    assertEmptyChip(chip);
    await chip.close();
});

test('a fresh column leaves Loading when the index and then the document arrive without a focus change', async () => {
    world.layout = { children: [COLUMN] };
    world.panes = [agentPane];
    world.focusedTab = agentPane.tab;
    world.focusedPane = agentPane.pane;
    const releaseIndex = holdFileRead(INDEX);
    const releaseDoc = holdFileRead(docPath(agentPane.tab));
    const chip = await mount({ role: 'chip' });
    const column = await mount({ role: 'column' });
    try {
        assertEmptyChip(chip);
        assert.match(text(column.render()), /Loading…/);
        releaseIndex();
        await settle();
        const rows = world.shared.get('tab-recap.rows');
        assert.ok(Array.isArray(rows) && rows.length > 0);
        assert.match(text(column.render()), /Loading…/);
        releaseDoc();
        await settle();
        const body = text(column.render());
        assert.match(body, /Running the tests/);
        assert.doesNotMatch(body, /Loading…/);
    } finally {
        releaseIndex();
        releaseDoc();
        await column.close();
        await chip.close();
    }
});

test('the strip shows the lane of its pane, the headline in red, and the context meter', async () => {
    world.panes = [agentPane];
    const view = await mount(STRIP);
    const tree = view.render();
    assert.equal(dataOf(tree).id, 'strip-w1:p1');
    assert.equal(iconsOf(tree)[0], `${ICON}blocked.svg`);
    const headline = byId(tree, 'strip-hl-w1:p1');
    assert.match(text(headline), /Which effort should the curator default to/);
    assert.deepEqual(callsOf(headline, 'text_color').map((args) => args[0]), [DARK['blocked']]);
    assert.match(text(tree), /50%/);
    assert.ok(view.cx.intervals().includes(15_000));
});

test('a strip click opens the brief of its tab', async () => {
    world.panes = [agentPane];
    const view = await mount(STRIP);
    click(view.render(), view.cx);
    assert.deepEqual(world.overlays.map((one) => one.spec), [{ ...WINDOW, props: { role: 'brief', tab: 'w1:t1' } }]);
});

test('a pane that is not an agent shows its title in a neutral line with no click', async () => {
    world.panes = [{ pane: 'w1:p1', tab: 'w1:t4', terminal: 'w1:term', title: 'zsh', status: null }];
    const view = await mount(STRIP);
    const tree = view.render();
    assert.match(text(tree), /^zsh$/);
    assert.equal(dataOf(tree).handlers.size, 0);
});

test('a strip for a pane that does not exist renders nothing and does not throw', async () => {
    const view = await mount(STRIP);
    assert.doesNotThrow(() => view.render());
    assert.equal(dataOf(view.render()).children.length, 0);
});

test('the strip shows the Compacting pill while its lane compacts', async () => {
    world.panes = [agentPane];
    setStage('w1:t1', 0, stageRecord('restoring', 4000));
    const view = await mount(STRIP);
    assert.match(text(view.render()), /Compacting/);
    setStage('w1:t1', 0, stageRecord('compacted', 4000));
    view.cx.advance(15_000);
    await settle();
    assert.doesNotMatch(text(view.render()), /Compacting/);
});

test('a toast is posted once for a finished compaction, per stage time', async () => {
    setStage('w1:t1', 0, stageRecord('compacted', 30_000));
    stamp();
    const view = await mount({ role: 'chip' });
    assert.equal(world.notices.length, 1);
    assert.deepEqual(world.notices[0], { title: 'Compacted, 80% to 5%', body: 'lane w1:p1 · 41 s' });
    assert.deepEqual(world.noticeSpecs[0]?.['action'], { name: 'pane.focus', args: { terminal: 'w1:p1' } });
    view.cx.advance(15_000);
    await settle();
    patchRow('w1:t1', (row) => { row['at'] = Number(row['at']) + 1; });
    touch();
    await settle();
    assert.equal(world.notices.length, 1);
});

test('a later compaction of the same lane posts a second toast', async () => {
    setStage('w1:t1', 0, stageRecord('compacted', 30_000));
    stamp();
    await mount({ role: 'chip' });
    setStage('w1:t1', 0, stageRecord('compacted', 10_000));
    patchRow('w1:t1', (row) => { row['at'] = Number(row['at']) + 5; });
    touch();
    await settle();
    assert.equal(world.notices.length, 2);
    assert.notEqual(world.noticeSpecs[0]?.['title'], undefined);
});

test('a compaction finished long ago posts nothing', async () => {
    setStage('w1:t1', 0, stageRecord('compacted', 20 * 60_000));
    stamp();
    await mount({ role: 'chip' });
    assert.deepEqual(world.notices, []);
});

test('an unreadable index leaves the chip rendering and posting nothing', async () => {
    world.files.set('/state/gui/index.json', '{nope');
    const view = await mount({ role: 'chip' });
    assert.doesNotThrow(() => view.render());
    assert.ok(hasId(view.render(), 'tab-recap-chip'));
});
