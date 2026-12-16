import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build, docPath, fleet, install, live, setStage, stageRecord, patchDoc, patchRow } from './support/fixture.ts';
import { DARK, GUI_DIR, LIGHT, NOW, command, holdFileRead, reset, touch, world, type Reply } from './support/herdr.ts';
import { FakeScroll, dataOf, isEl, scrolled } from './support/kit.ts';
import { mount, type Mounted } from './support/mount.ts';
import { settle, storage } from './support/register.ts';
import { FakeApi, until, type SettingsAnswer } from './support/fake-api.ts';
import { byId, callsOf, click, find, hasId, iconsOf, sizeChange, text, walk } from './support/tree.ts';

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

function recapSections(tab: string, sections: Record<string, unknown>): void {
    patchDoc(tab, (doc) => {
        doc['tasks'] = [{ id: 't1', sections: { goal: '', now: [], needs: [], done: [], decisions: [], next: [], links: [], ...sections } }];
        doc['at'] = Number(doc['at'] ?? NOW) + 1;
        doc['recapAt'] = Number(doc['recapAt'] ?? NOW) + 1;
    });
}

function assertEmptyChip(chip: Mounted): void {
    const { kind, calls, children } = dataOf(chip.render());
    assert.equal(kind, 'div');
    assert.deepEqual(calls, []);
    assert.deepEqual(children, []);
}

test('the column follows panes and tabs, reloads its own recap and opens the shown tab in Brief', async () => {
    world.layout = { children: [COLUMN] };
    world.panes = [agentPane, { pane: 'w1:p2', tab: 'w1:t1', terminal: 'w1:p2', title: 'worker', status: 'working' },
        { pane: 'w1:p3', tab: 'w1:t2', terminal: 'w1:p3', title: 'writer', status: 'working' }];
    world.focusedTab = 'w1:t1';
    world.focusedPane = 'w1:p1';
    recapSections('w1:t1', { goal: 'Ship it', now: ['Running the tests'], needs: ['Which effort should the curator default to'] });
    recapSections('w1:t2', { now: ['Drafting posts'] });
    const chip = await mount({ role: 'chip' });
    const column = await mount({ role: 'column' });
    chip.render();
    await settle();
    const first = column.render();
    assert.match(text(first), /50%/);
    const header = byId(first, 'column-header');
    assert.deepEqual(callsOf(byId(header, 'column-needs-jump'), 'tooltip'), [['Needs you · 1']]);
    assert.doesNotMatch(text(header), /working/);
    const need = byId(first, 'column-section-t1-needs');
    assert.match(text(first), /Which effort should the curator default to/);
    assert.ok(walk(need).some((node) => callsOf(node, 'text_color').some((args) => args[0] === DARK['blocked'])));
    assert.equal(walk(first).filter((node) => callsOf(node, 'overflow_y_scrollbar').length > 0).length, 1);
    assert.deepEqual(column.cx.intervals().toSorted((a, b) => a - b), [15_000, 60_000]);
    assert.equal(world.watchWaiters.length, 2);
    scrolled.length = 0;
    click(byId(header, 'column-needs-jump'), column.cx);
    const body = byId(first, 'column-body-w1:t1');
    const item = dataOf(body).children[scrolled[0] ?? -1];
    assert.ok(item && typeof item === 'object');
    assert.match(text(item), /NEEDS YOU/);
    click(byId(first, 'column-lane-t1-w1:p2'), column.cx);
    assert.deepEqual(world.runLog.at(-1), { name: 'pane.focus', args: { pane: 'w1:p2' } });

    world.focusedPane = 'w1:p2';
    chip.render();
    await settle();
    assert.match(text(column.render()), /20%/);
    assert.match(text(column.render()), /Which effort/);
    world.focusedTab = 'w1:t2';
    world.focusedPane = 'w1:p3';
    assert.doesNotMatch(text(column.render()), /Which effort/);
    chip.render();
    await settle();
    assert.match(text(column.render()), /Drafting posts/);
    recapSections('w1:t2', { now: ['Reviewing drafts'] });
    touch();
    await settle();
    const updated = column.render();
    assert.match(text(updated), /Reviewing drafts/);
    assert.equal(hasId(updated, 'column-needs-jump'), false);
    click(byId(updated, 'column-brief'), column.cx);
    assert.deepEqual(world.overlays.map((one) => one.spec), [{ ...WINDOW, props: { role: 'brief', tab: 'w1:t2' } }]);
    await column.close();
    await chip.close();
});

test('the column retains the chosen standalone recap when a native scope appears in the same tab', async () => {
    const tab = 'tb4c3';
    const terminal = 't6c';
    const standalone = `hc:${terminal}`;
    const lane = { pane: terminal, status: 'working' };
    const standaloneView = build({ tab: standalone, lanes: [lane], facts: [{ id: 'plain', section: 'now', text: 'Working from plain hc', minutesAgo: 5 }] });
    const fallback = build({ tab: 'tb-other', lanes: [lane], facts: [] });
    install([fallback, standaloneView]);
    recapSections(standalone, { now: ['Working from plain hc'] });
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
        click(byId(first, 'column-brief'), column.cx);
        assert.deepEqual(world.overlays.at(-1)?.spec, { ...WINDOW, props: { role: 'brief', tab: standalone } });

        const filed = build({ tab, lanes: [lane], facts: [{ id: 'filed', section: 'now', text: 'Working in the app tab', minutesAgo: 5 }] });
        install([standaloneView, filed]);
        recapSections(tab, { now: ['Working in the app tab'] });
        touch();
        await settle();
        assert.match(text(column.render()), /Working from plain hc/);
        assert.ok(!world.fileReads.includes(docPath(tab)));
    } finally {
        await column.close();
        await chip.close();
    }
});

test('the column keeps its recap while focus moves between filed and standalone agents in one tab', async () => {
    const tab = 'tb4c3';
    const standalone = 'hc:t6c';
    const plainLane = { pane: 't6c', status: 'working' };
    const filedLane = { pane: 't8', status: 'working' };
    install([
        build({ tab, lanes: [filedLane], facts: [{ id: 'filed', section: 'now', text: 'Filed agent work', minutesAgo: 5 }] }),
        build({ tab: standalone, lanes: [plainLane], facts: [{ id: 'plain', section: 'now', text: 'Plain agent work', minutesAgo: 5 }] }),
    ]);
    recapSections(tab, { now: ['Filed agent work'] });
    recapSections(standalone, { now: ['Plain agent work'] });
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
        assert.match(text(column.render()), /Plain agent work/);
        assert.ok(!world.fileReads.includes(docPath(tab)));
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
    assert.match(text(column.render()), /Tab Recap does not follow an agent in this tab/);

    world.files.set(INDEX, '{}');
    touch();
    await settle();
    assert.match(text(column.render()), /The recap folder could not be read/);

    world.files.delete(INDEX);
    touch();
    await settle();
    assert.match(text(column.render()), /No recaps yet/);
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

test('a cold column shows live information and progress before the index and recap arrive', async () => {
    world.layout = { children: [COLUMN] };
    world.panes = [agentPane];
    world.focusedTab = agentPane.tab;
    world.focusedPane = agentPane.pane;
    recapSections(agentPane.tab, { now: ['Running the tests'] });
    const releaseIndex = holdFileRead(INDEX);
    const releaseDoc = holdFileRead(docPath(agentPane.tab));
    const chip = await mount({ role: 'chip' });
    const column = await mount({ role: 'column' });
    try {
        assertEmptyChip(chip);
        const liveOnly = column.render();
        assert.match(text(liveOnly), /Blocked/);
        assert.doesNotMatch(text(liveOnly), /Loading…/);
        assert.ok(hasId(liveOnly, 'column-updating'));
        releaseIndex();
        await settle();
        const rows = world.shared.get('tab-recap.rows');
        assert.ok(Array.isArray(rows) && rows.length > 0);
        const indexed = column.render();
        assert.match(text(indexed), /Which effort/);
        assert.doesNotMatch(text(indexed), /Loading…/);
        assert.ok(hasId(indexed, 'column-updating'));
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

test('body loading appears only before the column has any tab information', async () => {
    world.layout = { children: [COLUMN] };
    world.panes = [];
    const release = holdFileRead(INDEX);
    const column = await mount({ role: 'column' });
    try {
        const cold = column.render();
        assert.equal(text(byId(cold, 'column-empty')), 'Loading…');
        assert.ok(hasId(cold, 'column-updating'));
        world.panes = [agentPane];
        world.focusedTab = agentPane.tab;
        world.focusedPane = agentPane.pane;
        const withLane = column.render();
        assert.match(text(withLane), /Blocked/);
        assert.equal(hasId(withLane, 'column-empty'), false);
        assert.ok(hasId(withLane, 'column-updating'));
    } finally {
        release();
        await column.close();
    }
});

test('a Spanish column uses the same edges and keeps the quote, link and Brief targets separate', async () => {
    const tab = 'w1:t1';
    const url = 'https://example.org/what\'s-new';
    const prompt = `Confirma la fecha. ${'Lee la nota del proyecto. '.repeat(12)}Fin del mensaje.`;
    const longFact = 'Comprobación de compatibilidad. '.repeat(16) + 'Fin de la comprobación.';
    const built = build({ tab, lanes: [{ pane: agentPane.pane, title: 'Migración', status: 'blocked' }], facts: [] });
    install([built]);
    recapSections(tab, { goal: 'Actualizar la API', now: [longFact], needs: ['Confirma el cambio'], links: [url] });
    patchDoc(tab, (doc) => {
        doc['writing'] = 'writing';
        doc['backend'] = 'claude/haiku';
        doc['versions'] = { daemon: '1.7', plugin: '1.8', stale: 'yes' };
        doc['lanes'] = [{ ...built.typed.lanes[0], heading: 'Migración', lastPrompt: prompt, git: { branch: 'feat/checkout', ahead: 2, changed: 1 } }];
    });
    live([{ id: tab, name: 'Migración', status: 'blocked' }]);
    world.layout = { children: [COLUMN] };
    world.focusedTab = tab;
    world.focusedPane = agentPane.pane;
    world.panes = [agentPane];
    world.shared.set('tab-recap.lang', 'es');
    world.light = true;
    const chip = await mount({ role: 'chip' });
    const column = await mount({ role: 'column' });
    try {
        world.shared.set('tab-recap.lang', 'es');
        const tree = column.render();
        assert.match(text(tree), /RESUMEN\sDE\sPESTAÑA.*Escribiendo/);
        assert.deepEqual(callsOf(byId(tree, 'column-metadata-line'), 'tooltip'), [['claude/haiku']]);
        assert.match(text(tree), /Daemon v1\.7.*plugin v1\.8/);
        assert.match(text(tree), /OBJETIVO.*AHORA.*TE NECESITA.*HECHO —.*DECISIONES —.*SIGUIENTE —.*ENLACES/);
        assert.match(text(tree), /2 sin subir.*1 cambiado/);
        assert.match(text(tree), /Fin de la comprobación/);
        assert.equal(text(tree).match(/Migración/g)?.length, 1);
        assert.ok(walk(tree).some((node) => callsOf(node, 'bg').some((args) => args[0] === LIGHT['blocked'])));
        const quote = byId(tree, 'column-lane-t1-w1:p1-prompt');
        assert.match(text(quote), /^Confirma la fecha.*…$/);
        assert.deepEqual(callsOf(quote, 'tooltip'), [['Último mensaje']]);
        click(quote, column.cx);
        assert.equal(text(byId(column.render(), 'column-lane-t1-w1:p1-prompt')), prompt);
        const link = find(tree, (data) => data.kind === 'TextView');
        const markdown = dataOf(link).extra.get('markdown');
        assert.ok(typeof markdown === 'string');
        assert.match(markdown, /what&#39;s-new\]\(/);
        dataOf(link).handlers.get('on_link_click')?.(url, column.cx);
        assert.ok(world.execLog.some((call) => call.argv.includes(url)));
        assert.deepEqual(world.overlays, []);
    } finally {
        await column.close();
        await chip.close();
    }
});

const READING = { goal: 'Preserve this goal', now: ['Current work'], done: ['Read this completed item', 'Another completed item'], next: ['Next work'] };
const FIRST_TAB = 'w1:t1';
const SECOND_TAB = 'w1:t2';
const SHELL_PANE = 'shell-pane';
const PROMPT = `A long prompt for the column. ${'Keep this line visible. '.repeat(11)}The end of the prompt.`;

async function readingColumn(api?: FakeApi): Promise<{ chip: Mounted; column: Mounted }> {
    world.layout = { children: [COLUMN] };
    world.panes = [agentPane, { pane: SHELL_PANE, tab: FIRST_TAB, terminal: 'shell', title: 'Shell', status: null },
        { pane: 'scratch', tab: FIRST_TAB, terminal: null, title: 'Scratch', status: null },
        { pane: 'w1:p3', tab: SECOND_TAB, terminal: 'w1:p3', title: 'Writer', status: 'working' }];
    world.focusedTab = FIRST_TAB;
    world.focusedPane = agentPane.pane;
    recapSections(FIRST_TAB, READING);
    recapSections(SECOND_TAB, { now: ['Work in the other tab'] });
    patchDoc(FIRST_TAB, (doc) => {
        if (Array.isArray(doc['lanes'])) doc['lanes'] = doc['lanes'].map((lane: object) => ({ ...lane, lastPrompt: PROMPT }));
    });
    if (api) {
        api.index = world.files.get(INDEX) ?? null;
        const written = world.files.get(docPath(FIRST_TAB));
        assert.ok(written);
        api.tabs.set(FIRST_TAB, written);
        api.advertise();
    }
    const chip = await mount({ role: 'chip' });
    const column = await mount({ role: 'column' });
    return { chip, column };
}

function columnRow(child: object, top: number, model: { tops: Map<string, number>; heights: ReadonlyMap<string, number>; measures: Map<object, number> }): number {
    const id = dataOf(child).id;
    assert.ok(id);
    if (id === 'column-scroll-anchor') {
        model.tops.set(id, Number(callsOf(child, 'top')[0]?.[0]));
        return top;
    }
    model.tops.set(id, top);
    const height = (model.heights.get(id) ?? 20) + Number(callsOf(child, 'pt')[0]?.[0] ?? 0);
    model.measures.set(child, height);
    return top + height;
}

function columnFrame(column: Mounted, heights: ReadonlyMap<string, number> = new Map()): { tree: object; scroll: FakeScroll; tops: Map<string, number> } {
    const tree = column.render();
    const body = find(tree, (data) => data.calls.some((call) => call.name === 'track_scroll'));
    const scroll = callsOf(body, 'track_scroll')[0]?.[0];
    assert.ok(scroll instanceof FakeScroll);
    const tops = new Map<string, number>();
    let top = 12;
    const children = dataOf(body).children;
    const measures = new Map<object, number>();
    for (const child of children) {
        assert.ok(typeof child === 'object');
        top = columnRow(child, top, { tops, heights, measures });
    }
    scroll.extent = top + 12;
    const bottom = Math.max(0, scroll.extent - scroll.viewport_size().height);
    scroll.y = Math.min(scroll.y, bottom);
    for (const [child, height] of measures) sizeChange(child, 280, height, column.cx);
    const request = scroll.request;
    if (request !== null) {
        const child = children[request];
        assert.ok(typeof child === 'object');
        if (dataOf(child).id === 'column-scroll-anchor') scroll.y = Math.min(tops.get('column-scroll-anchor') ?? 0, bottom);
        scroll.request = null;
    }
    return { tree, scroll, tops };
}

function staysVisible(tree: object): void {
    const body = text(tree);
    assert.match(body, /Preserve this goal.*Current work.*Read this completed item.*Next work/);
    assert.doesNotMatch(body, /Loading…/);
}

function focusTab(column: Mounted, tab: string, pane: string | null): void {
    world.focusedTab = tab;
    world.focusedPane = pane;
    column.render();
}

test('two chips and two columns keep the visible recap through a slow and failed second copy', async () => {
    const { chip, column } = await readingColumn();
    const first = column.render();
    staysVisible(first);
    const path = docPath(FIRST_TAB);
    const release = holdFileRead(path);
    const otherChip = await mount({ role: 'chip' });
    const otherColumn = await mount({ role: 'column' });
    try {
        assertEmptyChip(otherChip);
        const warm = otherColumn.render();
        staysVisible(warm);
        assert.ok(hasId(warm, 'column-updating'));
        staysVisible(column.render());
        world.files.set(path, '{');
        release();
        await until(() => /Previous\srecap/.test(text(otherColumn.render())), 'second copy failure');
        staysVisible(column.render());
        assert.equal(world.shared.has('tab-recap.column'), false);
    } finally {
        release();
        await otherColumn.close();
        await otherChip.close();
        await column.close();
        await chip.close();
    }
});

test('a reloaded column draws the persisted recap in its first frame while both reads are blocked', async () => {
    const { chip, column } = await readingColumn();
    staysVisible(column.render());
    await column.close();
    const releaseIndex = holdFileRead(INDEX);
    const releaseDoc = holdFileRead(docPath(FIRST_TAB));
    const reopened = await mount({ role: 'column' });
    try {
        const first = reopened.render();
        staysVisible(first);
        assert.ok(hasId(first, 'column-updating'));
        releaseIndex();
        await settle();
        staysVisible(reopened.render());
        releaseDoc();
        await until(() => !hasId(reopened.render(), 'column-updating'), 'reload revalidated');
        staysVisible(reopened.render());
    } finally {
        releaseIndex();
        releaseDoc();
        await reopened.close();
        await chip.close();
    }
});

test('a first visit shows the index headline and lane while another tab recap is pending', async () => {
    const { chip, column } = await readingColumn();
    const release = holdFileRead(docPath(SECOND_TAB));
    try {
        patchRow(SECOND_TAB, (row) => { row['headline'] = 'Sketch the release notes'; row['needs'] = 2; });
        focusTab(column, SECOND_TAB, 'w1:p3');
        touch();
        await until(() => text(column.render()).includes('Sketch the release notes'), 'updated index headline');
        const first = column.render();
        assert.match(text(first), /Working.*Sketch the release notes/);
        assert.equal(text(byId(first, 'column-needs-jump')), '2');
        assert.ok(hasId(first, 'column-updating'));
        assert.equal(hasId(first, 'column-section-t1-now'), false);
        assert.doesNotMatch(text(first), /Loading…|Preserve this goal/);
        release();
        await until(() => text(column.render()).includes('Work in the other tab'), 'first full recap');
        assert.equal(hasId(column.render(), 'column-headline-text'), false);
        assert.equal(hasId(column.render(), 'column-updating'), false);
    } finally {
        release();
        await column.close();
        await chip.close();
    }
});

test('a visible focus change starts one document read before the next timer tick', async () => {
    const { chip, column } = await readingColumn();
    const path = docPath(SECOND_TAB);
    const release = holdFileRead(path);
    const reads = (): number => world.fileReads.filter((file) => file === path).length;
    try {
        world.layout = { children: [{ ...COLUMN, hidden: true }] };
        focusTab(column, SECOND_TAB, 'w1:p3');
        await settle();
        assert.equal(reads(), 0);

        world.layout = { children: [COLUMN] };
        focusTab(column, SECOND_TAB, 'w1:p3');
        await Promise.resolve();
        assert.equal(reads(), 1);
        assert.ok(hasId(column.render(), 'column-updating'));
        focusTab(column, FIRST_TAB, agentPane.pane);
        focusTab(column, SECOND_TAB, 'w1:p3');
        touch();
        await settle();
        assert.equal(reads(), 1);

        release();
        await until(() => text(column.render()).includes('Work in the other tab'), 'recap without polling');
        assert.equal(reads(), 1);
    } finally {
        release();
        await column.close();
        await chip.close();
    }
});

test('a column initialized hidden starts reading when it first becomes visible', async () => {
    world.layout = { children: [{ ...COLUMN, hidden: true }] };
    world.panes = [agentPane];
    world.focusedTab = FIRST_TAB;
    world.focusedPane = agentPane.pane;
    recapSections(FIRST_TAB, READING);
    const column = await mount({ role: 'column' });
    try {
        assert.ok(!world.fileReads.includes(docPath(FIRST_TAB)));
        world.layout = { children: [COLUMN] };
        column.render();
        await until(() => text(column.render()).includes('Preserve this goal'), 'first visible recap');
    } finally {
        await column.close();
    }
});

test('the column retains one scroll handle and the same output during a same-document refetch', async () => {
    const { chip, column } = await readingColumn();
    const release = holdFileRead(docPath(FIRST_TAB));
    const before = columnFrame(column);
    before.scroll.y = 48;
    const start = text(before.tree);
    const writes = world.sharedWrites;
    try {
        touch();
        await settle();
        const pending = columnFrame(column);
        assert.equal(text(pending.tree).replace(' Updating…', ''), start);
        assert.ok(hasId(pending.tree, 'column-updating'));
        assert.deepEqual(callsOf(byId(pending.tree, 'column-updating'), 'tooltip'), [['Updating this tab’s recap']]);
        assert.deepEqual([...pending.tops], [...before.tops]);
        release();
        await settle();
        const after = columnFrame(column);
        assert.equal(text(after.tree), start);
        assert.equal(hasId(after.tree, 'column-updating'), false);
        assert.equal(after.scroll, before.scroll);
        assert.equal(after.scroll.y, 48);
        assert.equal(world.sharedWrites, writes);
    } finally {
        release();
        await column.close();
        await chip.close();
    }
});

test('the age clock updates the label without a data refetch or scroll change', async () => {
    const { chip, column } = await readingColumn();
    try {
        const before = columnFrame(column);
        const label = text(byId(before.tree, 'column-meta'));
        const reads = world.fileReads.length;
        before.scroll.y = 48;
        world.now += 3_600_000;
        assert.equal(text(byId(column.render(), 'column-meta')), label);
        const timer = column.cx.timers.find((each) => each.ms === 60_000);
        assert.ok(timer);
        timer.body(column.cx);
        const after = columnFrame(column);
        assert.notEqual(text(byId(after.tree, 'column-meta')), label);
        assert.equal(world.fileReads.length, reads);
        assert.equal(after.scroll.y, 48);
    } finally {
        await column.close();
        await chip.close();
    }
});

test('a column that does not render while hidden reloads when shown again', async () => {
    const { chip, column } = await readingColumn();
    try {
        staysVisible(column.render());
        const path = docPath(FIRST_TAB);
        const reads = world.fileReads.filter((file) => file === path).length;
        world.layout = { children: [{ ...COLUMN, hidden: true }] };
        recapSections(FIRST_TAB, { ...READING, done: [...READING.done, 'Read after reopening'] });
        touch();
        column.cx.advance(60_000);
        await settle();
        assert.equal(world.fileReads.filter((file) => file === path).length, reads);

        world.layout = { children: [COLUMN] };
        staysVisible(column.render());
        await until(() => text(column.render()).includes('Read after reopening'), 'shown column reload');
    } finally {
        await column.close();
        await chip.close();
    }
});

test('the reader stays inside the same DONE item when a newer recap inserts another item above it', async () => {
    const { chip, column } = await readingColumn();
    try {
        const before = columnFrame(column);
        const item = [...before.tops.keys()].find((id) => id.includes('Read this completed item'));
        assert.ok(item);
        const top = before.tops.get(item);
        assert.equal(typeof top, 'number');
        before.scroll.y = Number(top) + 5;
        recapSections(FIRST_TAB, { ...READING, done: ['A new completed item', ...READING.done] });
        touch();
        await settle();
        const measured = columnFrame(column);
        staysVisible(measured.tree);
        assert.match(text(measured.tree), /A new completed item/);
        assert.ok(measured.tops.has(item));
        const after = columnFrame(column);
        assert.equal(after.scroll, before.scroll);
        assert.equal(after.scroll.y, Number(after.tops.get(item)) + 5);
        assert.ok(after.scroll.y > Number(top) + 5);
    } finally {
        await column.close();
        await chip.close();
    }
});

test('a lane gaining height above the viewport keeps the same intra-item offset', async () => {
    const { chip, column } = await readingColumn();
    try {
        const before = columnFrame(column);
        const lane = 'column-lane-row-t1-w1:p1';
        const goal = [...before.tops.keys()].find((id) => id.includes('Preserve this goal'));
        assert.ok(goal);
        const top = Number(before.tops.get(goal));
        before.scroll.y = top + 7;
        const heights = new Map([[lane, 56]]);
        columnFrame(column, heights);
        const after = columnFrame(column, heights);
        assert.equal(after.scroll.y, Number(after.tops.get(goal)) + 7);
        assert.equal(after.scroll.y - top, 43);
    } finally {
        await column.close();
        await chip.close();
    }
});

test('a shrinking lane restores the first visible item even after the native area clamps its position', async () => {
    const { chip, column } = await readingColumn();
    try {
        const tall = new Map([['column-lane-row-t1-w1:p1', 640]]);
        const before = columnFrame(column, tall);
        const goal = [...before.tops.keys()].find((id) => id.includes('Preserve this goal'));
        assert.ok(goal);
        const initial = Number(before.tops.get(goal)) + 7;
        before.scroll.y = initial;
        const clamped = columnFrame(column);
        assert.ok(clamped.scroll.y < initial);
        const after = columnFrame(column);
        assert.equal(after.scroll.y, Number(after.tops.get(goal)) + 7);
    } finally {
        await column.close();
        await chip.close();
    }
});

test('writing and partial rewrites keep the completed recap and its scroll offset', async () => {
    const { chip, column } = await readingColumn();
    try {
        const { scroll } = columnFrame(column);
        scroll.y = 48;
        patchDoc(FIRST_TAB, (doc) => { doc['tasks'] = []; doc['writing'] = 'writing'; doc['recapAt'] = null; });
        touch();
        await settle();
        const after = columnFrame(column);
        staysVisible(after.tree);
        assert.match(text(after.tree), /Writing…/);
        assert.ok(hasId(after.tree, 'column-updating'));
        assert.equal(after.scroll.y, 48);
    } finally {
        await column.close();
        await chip.close();
    }
});

test('an unreadable or missing document keeps the previous recap at the same offset', async () => {
    const { chip, column } = await readingColumn();
    try {
        const { scroll } = columnFrame(column);
        scroll.y = 48;
        const path = docPath(FIRST_TAB);
        world.files.set(path, '{');
        touch();
        await settle();
        const unreadable = columnFrame(column);
        staysVisible(unreadable.tree);
        assert.match(text(unreadable.tree), /Previous\srecap/);
        assert.equal(unreadable.scroll.y, 48);
        world.files.delete(path);
        touch();
        await settle();
        const missing = columnFrame(column);
        staysVisible(missing.tree);
        assert.equal(missing.scroll.y, 48);
    } finally {
        await column.close();
        await chip.close();
    }
});

test('focus on a shell, mod or Brief keeps the pinned recap, offset and expanded prompt', async () => {
    const { chip, column } = await readingColumn();
    try {
        const before = columnFrame(column);
        const quote = find(before.tree, (data) => data.calls.some((call) => call.name === 'tooltip' && call.args[0] === 'Last prompt'));
        click(quote, column.cx);
        columnFrame(column);
        before.scroll.y = 48;
        for (const pane of [SHELL_PANE, 'scratch', null, agentPane.pane]) {
            focusTab(column, FIRST_TAB, pane);
            if (pane === null) world.focusedTab = null;
            chip.render();
            await settle();
            const after = columnFrame(column);
            staysVisible(after.tree);
            assert.match(text(after.tree), /The end of the prompt/);
            assert.equal(after.scroll, before.scroll);
            assert.equal(after.scroll.y, 48);
        }
    } finally {
        await column.close();
        await chip.close();
    }
});

test('an expanded prompt stays open when its lane moves to another recap group', async () => {
    const { chip, column } = await readingColumn();
    try {
        const first = column.render();
        click(byId(first, 'column-lane-t1-w1:p1-prompt'), column.cx);
        recapSections(FIRST_TAB, READING);
        patchDoc(FIRST_TAB, (doc) => {
            doc['tasks'] = [{ id: 'moved', sections: { ...READING, needs: [], decisions: [], links: [] } }];
        });
        touch();
        await until(() => hasId(column.render(), 'column-lane-moved-w1:p1-prompt'), 'new task group');
        const quote = byId(column.render(), 'column-lane-moved-w1:p1-prompt');
        assert.equal(callsOf(quote, 'max_h').length, 0);
        assert.equal(text(quote), PROMPT);
    } finally {
        await column.close();
        await chip.close();
    }
});

test('returning to a recently viewed tab shows the cached recap before its pending refetch', async () => {
    const { chip, column } = await readingColumn();
    const release = holdFileRead(docPath(FIRST_TAB));
    try {
        const before = columnFrame(column);
        before.scroll.y = 48;
        focusTab(column, SECOND_TAB, 'w1:p3');
        await settle();
        const other = columnFrame(column);
        assert.match(text(other.tree), /Work in the other tab/);
        assert.equal(other.scroll, before.scroll);
        assert.equal(other.scroll.y, 0);
        world.focusedTab = FIRST_TAB;
        world.focusedPane = agentPane.pane;
        staysVisible(columnFrame(column).tree);
        chip.render();
        await settle();
        staysVisible(columnFrame(column).tree);
    } finally {
        release();
        await column.close();
        await chip.close();
    }
});

test('an unchanged index poll keeps the same rows, offset and snapshot', async () => {
    const { chip, column } = await readingColumn();
    try {
        const before = columnFrame(column);
        before.scroll.y = 48;
        const writes = world.sharedWrites;
        const requests = scrolled.length;
        column.cx.advance(15_000);
        await settle();
        const after = columnFrame(column);
        assert.deepEqual([...after.tops], [...before.tops]);
        assert.equal(text(after.tree), text(before.tree));
        assert.equal(after.scroll.y, 48);
        assert.equal(scrolled.length, requests);
        assert.equal(world.sharedWrites, writes);
    } finally {
        await column.close();
        await chip.close();
    }
});

test('a daemon interruption retains the cached recap until the recovered API publishes a newer one', async () => {
    const api = await FakeApi.start();
    const { chip, column } = await readingColumn(api);
    try {
        await until(() => api.holds.length >= 2 && text(column.render()).includes('Preserve this goal'), 'column ready and subscribed');
        const before = columnFrame(column);
        staysVisible(before.tree);
        before.scroll.y = 48;
        const saved = world.files.get(docPath(FIRST_TAB));
        assert.ok(saved);
        world.files.delete(INDEX);
        world.files.delete(docPath(FIRST_TAB));
        world.files.delete(`${GUI_DIR}/api.json`);
        api.eventsStatus = 503;
        api.publish('index');
        await until(() => /Previous\srecap/.test(text(column.render())), 'daemon fallback');
        await settle();
        const during = columnFrame(column);
        staysVisible(during.tree);
        assert.equal(during.scroll.y, 48);

        api.eventsStatus = 200;
        api.advertise();
        world.files.set(docPath(FIRST_TAB), saved);
        recapSections(FIRST_TAB, { ...READING, done: [...READING.done, 'Recovered daemon'] });
        const recovered = world.files.get(docPath(FIRST_TAB));
        assert.ok(recovered);
        api.tabs.set(FIRST_TAB, recovered);
        const indexed = build({ tab: FIRST_TAB, lanes: [{ pane: agentPane.pane, status: 'blocked' }], facts: [] });
        api.index = JSON.stringify({ tabs: [indexed.row] });
        chip.cx.advance(60_000);
        column.cx.advance(60_000);
        await until(() => {
            const body = text(column.render());
            return body.includes('Recovered daemon') && !/Previous\srecap/.test(body);
        }, 'daemon recovery');
        const after = columnFrame(column);
        staysVisible(after.tree);
        assert.equal(after.scroll.y, 48);
        assert.doesNotMatch(text(after.tree), /Previous\srecap/);
    } finally {
        await column.close();
        await chip.close();
        await api.stop();
    }
});

test('a cold column reads a standalone agent recap through the layout terminal owner and stays steady', async () => {
    const api = await FakeApi.start();
    const scope = 'hc:t8';
    const tab = 'workspace-tab';
    const lane = { pane: 't8', status: 'working' };
    const doc = build({ tab: scope, lanes: [lane], facts: [] });
    install([doc]);
    recapSections(scope, { now: ['Continue the checkout migration'] });
    const response = world.files.get(docPath(scope));
    assert.ok(response);
    api.index = JSON.stringify({ tabs: [{ ...doc.row, lanes: [] }] });
    api.tabs.set(scope, response);
    api.advertise();
    world.layout = { children: [COLUMN] };
    world.spaces = [{ id: 'space', name: 'workspace', active: true, tabs: [
        { id: 'placeholder', name: '1', status: null },
        { id: tab, name: 'Checkout migration', status: 'working', active: true },
    ] }];
    world.focusedTab = 'placeholder';
    world.focusedTerminal = lane.pane;
    world.agents = [{ tab, title: 'Checkout agent', address: lane.pane, status: lane.status, pane: 'agent' }];
    world.panes = [{ tab, pane: SHELL_PANE, terminal: 'shell', title: 'Shell', status: null }];
    const chip = await mount({ role: 'chip' });
    const column = await mount({ role: 'column' });
    try {
        await until(() => text(column.render()).includes('Continue the checkout migration'), 'standalone recap');
        const writes = world.sharedWrites;
        for (const terminal of [null, 'shell', lane.pane, null]) {
            world.focusedTerminal = terminal;
            chip.render();
            const body = text(column.render());
            assert.match(body, /^Checkout migration.*Continue the checkout migration/);
            assert.doesNotMatch(body, /Loading…|Waiting for an agent/);
        }
        assert.equal(world.sharedWrites, writes);
    } finally {
        await column.close();
        await chip.close();
        await api.stop();
    }
});

test('the column updates its shared language from daemon settings without reopening', async () => {
    const api = await FakeApi.start();
    const release = api.holdTabs();
    api.settingsReply = (): SettingsAnswer => ({ status: 200, body: { settings: [], locale: { effective: 'en' } } });
    const { chip, column } = await readingColumn(api);
    try {
        await until(() => hasId(column.render(), 'column-headline-text'), 'index headline while recap is held');
        const loading = columnFrame(column);
        assert.match(text(loading.tree), /TAB\sRECAP/);
        assert.equal(hasId(loading.tree, 'column-section-t1-goal'), false);
        assert.ok(loading.scroll.content_size().height - loading.scroll.viewport_size().height < 48);
        release();
        await until(() => hasId(column.render(), 'column-section-t1-goal'), 'full English recap');
        const before = columnFrame(column);
        staysVisible(before.tree);
        assert.ok(before.scroll.content_size().height - before.scroll.viewport_size().height >= 48);
        before.scroll.y = 48;
        api.settingsReply = (): SettingsAnswer => ({ status: 200, body: { settings: [], locale: { effective: 'es' } } });
        chip.cx.advance(30_000);
        await until(() => world.shared.get('tab-recap.lang') === 'es', 'live language');
        const after = columnFrame(column);
        assert.match(text(after.tree), /RESUMEN\sDE\sPESTAÑA/);
        staysVisible(after.tree);
        assert.equal(after.scroll, before.scroll);
        assert.equal(after.scroll.y, 48);
    } finally {
        release();
        await column.close();
        await chip.close();
        await api.stop();
    }
});

function wrapMetadata(words: readonly string[], width: number, gap: number, marker: number): string[] {
    const rows: string[] = [];
    let row = '';
    let used = 0;
    for (const [index, word] of words.entries()) {
        const size = word.length * 6 + (index === words.length - 1 ? marker : 0);
        if (row && used + gap + size > width) {
            rows.push(row);
            row = '';
            used = 0;
        }
        used += size + (row ? gap : 0);
        row = row ? `${row} ${word}` : word;
    }
    return [...rows, row];
}

function assertMetadata(column: Mounted, width: number, loading: boolean, expected: { fields: string[]; tip: string; lines: number }): void {
    sizeChange(column.render(), width, 500, column.cx);
    const body = byId(column.render(), `column-body-${FIRST_TAB}`);
    const meta = byId(body, 'column-metadata-line');
    const left = callsOf(body, 'pl')[0]?.[0];
    const right = callsOf(body, 'pr')[0]?.[0];
    assert.equal(left, 16);
    assert.equal(right, 24);
    assert.equal(callsOf(meta, 'flex_wrap').length, 1);
    assert.deepEqual(callsOf(meta, 'tooltip'), [['codex/gpt-6-luna']]);
    const tokens = dataOf(meta).children.filter(isEl);
    const slot = tokens.pop();
    assert.ok(slot);
    const [dot, label] = dataOf(slot).children;
    assert.ok(isEl(dot) && isEl(label));
    for (const token of [...tokens, label]) assert.equal(callsOf(token, 'whitespace_nowrap').length, 1);
    assert.equal(callsOf(slot, 'flex_none').length, 1);
    assert.deepEqual(callsOf(label, 'text_color'), [[DARK['muted']]]);
    assert.equal(callsOf(slot, 'invisible').length, loading ? 0 : 1);
    assert.equal(hasId(meta, 'column-updating'), loading);
    assert.deepEqual(callsOf(slot, 'tooltip'), loading ? [[expected.tip]] : []);
    const words = [...tokens, label].map(text);
    assert.deepEqual(words, expected.fields);
    const gap = Number(callsOf(meta, 'gap_x')[0]?.[0]);
    const marker = Number(callsOf(dot, 'size')[0]?.[0]) + Number(callsOf(slot, 'gap')[0]?.[0]);
    assert.equal(wrapMetadata(words, width - left - right, gap, marker).length, expected.lines);
}

test('localized updating text reserves one whole metadata field at 240, 320 and 560 px', async () => {
    const { chip, column } = await readingColumn();
    let release: (() => void) | undefined;
    try {
        patchDoc(FIRST_TAB, (doc) => {
            doc['at'] = NOW + 100;
            doc['recapAt'] = NOW - 3 * 60_000;
            doc['backend'] = 'codex/gpt-6-luna';
        });
        touch();
        await settle();
        const cases = [
            { locale: 'en', fields: ['TAB RECAP', '· 3 min ago', '· gpt-6-luna', 'Updating…'], tip: 'Updating this tab’s recap', lines: [2, 1, 1] },
            { locale: 'es', fields: ['RESUMEN DE PESTAÑA', '· hace 3 min', '· gpt-6-luna', 'Actualizando…'], tip: 'Actualizando el resumen de esta pestaña', lines: [2, 2, 1] },
        ];
        for (const loading of [false, true]) {
            if (loading) {
                release = holdFileRead(docPath(FIRST_TAB));
                touch();
                await settle();
            }
            for (const { locale, fields, tip, lines } of cases) {
                world.shared.set('tab-recap.lang', locale);
                [240, 320, 560].forEach((width, index) => assertMetadata(column, width, loading, { fields, tip, lines: lines[index] ?? 0 }));
            }
        }
    } finally {
        release?.();
        await column.close();
        await chip.close();
    }
});

test('the Spanish 320 px view keeps the sender, recap state, and short link labels readable', async () => {
    const { chip, column } = await readingColumn();
    try {
        const link = 'https://example.org/work/app/-/merge\\_requests/42';
        const fact = 'Current work includes additional context visible after wrapping.';
        recapSections(FIRST_TAB, { ...READING, needs: ['Confirm the rollout'], now: ['Current work…'], links: [link] });
        patchDoc(FIRST_TAB, (doc) => {
            const task = { sections: { goal: READING.goal, now: ['Current work…'], needs: ['Confirm the rollout'], done: READING.done, decisions: [], next: READING.next, links: [link] },
                facts: [{ id: 'current', section: 'now', text: fact }], regions: { now: ['current'] }, id: 't1' };
            const lane = { pane: agentPane.terminal, status: 'working', lastPrompt: `<hc from="remote/t2 agent">${PROMPT}</hc>` };
            doc['lanes'] = [lane];
            doc['tasks'] = [task];
            doc['backend'] = 'codex/model';
        });
        world.shared.set('tab-recap.lang', 'es');
        touch();
        await settle();
        const tree = column.render();
        sizeChange(tree, 320, 500, column.cx);
        const atDefaultWidth = column.render();
        const heading = byId(atDefaultWidth, 'column-header');
        const meta = byId(atDefaultWidth, 'column-metadata-line');
        assert.equal(callsOf(heading, 'flex_wrap').length, 0);
        assert.equal(callsOf(meta, 'flex_wrap').length, 1);
        assert.deepEqual(callsOf(meta, 'tooltip'), [['codex/model']]);
        assert.doesNotMatch(text(meta), /codex/);
        assert.match(text(atDefaultWidth), /de t2/);
        assert.doesNotMatch(text(atDefaultWidth), /<hc/);
        assert.match(text(atDefaultWidth), /additional context visible after wrapping/);
        const quote = find(atDefaultWidth, (data) => data.calls.some((call) => call.name === 'max_h' && call.args[0] === 32));
        assert.equal(callsOf(quote, 'overflow_hidden').length, 1);
        const rich = find(atDefaultWidth, (data) => data.kind === 'TextView');
        const markdown = dataOf(rich).extra.get('markdown');
        assert.ok(typeof markdown === 'string');
        assert.ok(markdown.includes('/merge_requests/42') && markdown.includes('42]('));
        sizeChange(atDefaultWidth, 240, 500, column.cx);
        assert.equal(callsOf(byId(column.render(), 'column-header'), 'flex_wrap').length, 1);
    } finally {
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

test('a later compaction posts a second toast while the window is hidden', async () => {
    setStage('w1:t1', 0, stageRecord('compacted', 30_000));
    stamp();
    await mount({ role: 'chip' });
    world.window.visible = false;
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
