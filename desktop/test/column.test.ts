import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MESSAGES } from 'herdr-desktop-mods/tab-recap/catalog';
import { columnFocus, columnOf, columnRecap, columnShown, columnSnapshot } from '../mods/tab-recap/column-model.js';
import { displayLinks } from "../mods/tab-recap/column-links.js";
import { localPaths, promptOf, unescapeMarkdown } from '../mods/tab-recap/column-content.js';
import doc from './fixtures/column-tab.json' with { type: 'json' };

const spaces = [{ id: 'space', tabs: [{ id: doc.tab, name: doc.name }, { id: 'other', name: 'Other tab' }] }];
const panes = [
    { pane: 'p1', tab: doc.tab, terminal: 't1', status: 'blocked' },
    { pane: 'p2', tab: doc.tab, terminal: 't2', status: 'idle' },
    { pane: 'p3', tab: doc.tab, terminal: 'shell', status: null },
    { pane: 'p4', tab: 'other', terminal: 't3', status: 'working' },
];
const rows = [{ tab: doc.tab, lanes: [{ terminal: 't1', name: doc.name, status: 'working' }] }];
const target = (pane: string | null): ReturnType<typeof columnFocus> => columnFocus({ space: 'space', tab: doc.tab, pane }, panes, spaces);
type Source = NonNullable<Parameters<typeof columnOf>[2]>;
type Snapshot = NonNullable<Source['snapshot']>;
const source = (recap: Snapshot["recap"] | null): Source => ({
    indexState: 'ready', daemon: 'running', scope: null,
    snapshot: recap === null ? null : { recap, revision: doc.at, ready: recap.state === 'ok', stale: false, writing: recap.state === 'ok' && recap.meta.writing, error: null, warnings: null },
});

test('the same recap follows the tab when switching panes, including a shell', () => {
    const snapshot = source(columnRecap(doc));
    const first = columnOf(target('p1'), rows, snapshot);
    const second = columnOf(target('p2'), rows, snapshot);
    const shell = columnOf(target('p3'), rows, snapshot);
    assert.equal(first.needs, 3);
    assert.equal(first.lanes, 2);
    const firstGroup = first.groups[0];
    const secondGroup = second.groups[0];
    const lane = firstGroup?.lanes[0];
    assert.ok(firstGroup && secondGroup && lane);
    assert.equal(lane.status, 'blocked');
    assert.equal(lane.jump, 'p1');
    assert.equal(lane.focused, true);
    assert.equal(secondGroup.lanes[1]?.focused, true);
    assert.deepEqual(secondGroup.sections, firstGroup.sections);
    assert.deepEqual(shell.groups[0]?.sections, firstGroup.sections);
    const other = columnFocus({ space: 'space', tab: 'other', pane: 'p4' }, panes, spaces);
    assert.equal(columnOf(other, rows, snapshot).empty, 'unfollowed');
    const pending = columnOf(other, [...rows, { tab: 'other', lanes: [{ terminal: 't3' }] }], snapshot);
    assert.equal(pending.empty, null);
    assert.equal(pending.loading, true);
    assert.equal(pending.needs, 0);
});

test('loading, unfollowed, missing, unreadable, and newer data have distinct states', () => {
    const cold = columnOf({ tab: undefined, live: [], pane: undefined }, [], null);
    assert.equal(cold.empty, 'loading');
    assert.equal(columnOf(target('p1'), rows, null).empty, null);
    assert.equal(columnOf(target('p1'), [], { ...source(null), indexState: 'loading' }).empty, null);
    assert.equal(columnOf(target('p1'), [], source(null)).empty, 'unfollowed');
    assert.equal(columnOf(target('p1'), rows, source(null)).empty, null);
    for (const [state, label] of [['missing', 'noRecap'], ['unreadable', 'unreadable'], ['newer', 'newer']] as const) {
        assert.equal(columnOf(target('p1'), rows, source({ tab: doc.tab, state })).empty, label);
    }
    assert.equal(columnRecap({ ...doc, lanes: { invalid: true } }), null);
    const shell = columnFocus({ space: 'space', tab: doc.tab, pane: 'p3' }, panes.slice(2, 3), spaces);
    assert.equal(columnOf(shell, [], source(null)).empty, 'noAgent');
});

test('daemon and index notices keep same-tab content and distinguish unreadable indexes', () => {
    const good = source(columnRecap(doc));
    const down = columnOf(target('p1'), rows, { ...good, daemon: 'down' });
    assert.equal(down.notice, null);
    assert.equal(down.stale, true);
    assert.equal(down.empty, null);
    assert.equal(down.meta?.at, doc.recapAt);
    assert.equal(down.needs, 3);
    const bareDown = columnOf(target('p1'), rows, { ...source(null), daemon: 'down' });
    assert.equal(bareDown.notice, 'down');
    assert.equal(bareDown.empty, null);
    const unreadable = columnOf(target('p1'), rows, { ...good, indexState: 'unreadable' });
    assert.equal(unreadable.notice, null);
    assert.equal(unreadable.stale, true);
});

test('missing, incomplete and older documents retain the displayed version until a newer recap is ready', () => {
    const previous = columnSnapshot(doc.tab, { state: 'ok', doc });
    const missing = { state: 'missing', doc: null } as const;
    assert.deepEqual(columnSnapshot(doc.tab, missing, previous), { ...previous, stale: true, writing: false });
    assert.equal(columnSnapshot('other', missing, previous).recap.state, 'missing');
    assert.equal(columnSnapshot('other', { state: 'ok', doc }, previous).recap.state, 'unreadable');
    const writing = { ...doc, writing: 'writing', tasks: [], at: doc.at + 5 };
    assert.deepEqual(columnSnapshot(doc.tab, { state: 'ok', doc: writing }, previous), { ...previous, stale: false, writing: true, warnings: [] });
    const older = { ...doc, recapAt: doc.recapAt - 1, at: doc.at + 5 };
    assert.deepEqual(columnSnapshot(doc.tab, { state: 'ok', doc: older }, previous), { ...previous, stale: true, writing: false });
    const failed = { ...doc, tasks: [], error: 'Writer paused', warnings: ['Remote copy is stale'] };
    const saved = columnSnapshot(doc.tab, { state: 'ok', doc: failed }, previous);
    assert.equal(saved.recap, previous.recap);
    assert.equal(saved.error, failed.error);
    assert.deepEqual(columnOf(target('p1'), rows, { ...source(null), scope: doc.tab, snapshot: saved }).warnings, failed.warnings);
    assert.equal(saved.stale, true);
    const newer = { ...doc, recapAt: doc.recapAt + 1, at: doc.at + 10 };
    assert.equal(columnSnapshot(doc.tab, { state: 'ok', doc: newer }, previous).revision, newer.at);
});

test('an explicitly completed newer empty recap replaces the previous body', () => {
    const previous = columnSnapshot(doc.tab, { state: 'ok', doc });
    const sections = { goal: '', now: [], needs: [], done: [], decisions: [], next: [], links: [] };
    const blank = { ...doc, recapAt: doc.recapAt + 1, at: doc.at + 10, tasks: [{ id: 'task-one', sections }] };
    const snapshot = columnSnapshot(doc.tab, { state: 'ok', doc: blank }, previous);
    const empty = columnOf(target('p1'), rows, { ...source(null), scope: doc.tab, snapshot });
    assert.ok(snapshot.ready);
    assert.equal(snapshot.stale, false);
    assert.equal(empty.meta?.at, blank.recapAt);
    assert.equal(empty.groups[0]?.sections.length, 7);
    assert.equal(empty.groups[0].sections.flatMap((entry) => entry.lines).length, 0);
});

test('writing, writer errors, warnings and the harness fallback do not erase the previous recap', () => {
    const writing = { ...doc, writing: 'writing', error: 'Writer paused', warnings: ['Remote copy is stale'] };
    const model = columnOf(target('p1'), rows, source(columnRecap(writing)));
    assert.equal(model.meta?.writing, true);
    assert.equal(model.needs, 3);
    assert.equal(model.error, writing.error);
    assert.deepEqual(model.warnings, writing.warnings);
    const firstWrite = columnOf(target('p1'), rows, source(columnRecap({ ...writing, tasks: [], recapAt: null, error: null })));
    assert.equal(firstWrite.empty, null);
    assert.equal(firstWrite.meta?.at, null);
    const fallback = columnOf(target('p1'), rows, source(columnRecap({ ...doc, tasks: [], claudeRecaps: ['A short native recap'] })));
    assert.equal(fallback.empty, null);
    assert.deepEqual(fallback.harness, ['A short native recap']);
});

test('legacy structured and Markdown recaps remain readable, with full long text and distinct empty sections', () => {
    const goal = '𐐀'.repeat(300);
    const old = columnRecap({ ...doc, version: 1, tasks: [{ sections: { goal } }] });
    const group = old?.groups[0];
    assert.ok(old && group);
    assert.equal(old.meta.legacy, true);
    assert.deepEqual(group.sections[0]?.lines.map(({ text, bullet }) => ({ text, bullet })), [{ text: goal, bullet: false }]);
    assert.deepEqual(group.sections[4]?.lines, []);
    const legacy = columnRecap({ ...doc, version: 1, tasks: [{ markdown: '## Ahora\n- Una comprobación\n\n## Te necesita\n- Aprobar la fecha\n\n## Decisiones\n—' }] });
    assert.deepEqual(legacy?.groups[0]?.sections.map((entry) => [entry.key, entry.lines.length]), [['now', 1], ['needs', 1], ['decisions', 0]]);
    const prompt = promptOf(goal);
    assert.equal(prompt.full, goal);
    assert.equal(prompt.preview, `${'𐐀'.repeat(160)}…`);
    assert.equal(promptOf('Short prompt').preview, 'Short prompt');
});

test('multiple tasks keep grouped lanes, task order and unassigned terminals', () => {
    const lanes = [...doc.lanes, { pane: 't2', title: 'Tests' }, { pane: 't3' }];
    const tasks = [...doc.tasks, { id: 'task-two', name: 'Review', sections: { now: ['Reviewing the checks.'] } }];
    const groups = [{ task: 'task-one', lanes: ['t1'] }, { task: 'task-two', lanes: ['t2'] }, { task: null, lanes: ['t3'] }];
    const snapshot = columnRecap({ ...doc, lanes, tasks, groups });
    assert.deepEqual(snapshot?.groups.map((group) => [group.task, group.lanes.map((lane) => lane.id)]),
        [['Checkout migration', ['t1']], ['Review', ['t2']], [null, ['t3']]]);
});

test('the column is recognized in a visible layout branch', () => {
    const column = { id: 'tab-recap-column', content: { mod: 'tab-recap', props: { role: 'column' } } };
    assert.equal(columnShown({ children: [column] }), true);
    assert.equal(columnShown({ children: [{ ...column, hidden: true }] }), false);
    assert.equal(columnShown({ children: [{ hidden: true, children: [column] }] }), false);
    assert.equal(columnShown({ type: 'stack', active: 'shell', children: [column, { id: 'shell' }] }), false);
    assert.equal(columnShown({ type: 'stack', active: column.id, children: [column, { id: 'shell' }] }), true);
});

function assertLabel(value: unknown): void {
    assert.ok(typeof value === 'string' && value.trim().length > 0);
}

test('column labels and empty states exist in English and Spanish', () => {
    const textKeys = ['noAgent', 'unfollowed', 'loading', 'goal', 'links', 'openBrief', 'title', 'writing', 'updating', 'updatingTip', 'previous', 'cached', 'justNow', 'lastPrompt', 'screen', 'harness'];
    const formatterArgs = {
        compact: [40, '200k'], gitAhead: [2], gitChanged: [1], stale: ['1.7', '1.8'], error: ['Retry'], task: [1], from: ['t2'],
    } as const;
    for (const locale of ['en', 'es']) {
        const messages = MESSAGES[locale];
        assert.ok(messages);
        const labels = messages['column'];
        assert.ok(typeof labels === 'object' && labels !== null);
        assert.deepEqual(Object.keys(labels).toSorted(), [...textKeys, ...Object.keys(formatterArgs), 'status'].toSorted());
        for (const key of textKeys) assertLabel(Reflect.get(labels, key));
        for (const [key, args] of Object.entries(formatterArgs)) {
            const formatter: unknown = Reflect.get(labels, key);
            assert.ok(typeof formatter === 'function');
            assertLabel(Reflect.apply(formatter, undefined, args));
        }
        const status: unknown = Reflect.get(labels, 'status');
        assert.ok(typeof status === 'object' && status !== null);
        assert.deepEqual(Object.keys(status).toSorted(), ['blocked', 'done', 'idle']);
        Object.values(status).forEach(assertLabel);
        for (const key of ['noRecap', 'noIndex', 'noIndexRead', 'down', 'unreadable', 'older', 'now', 'next', 'decisions']) {
            assertLabel(messages[key]);
        }
        const pills = messages['pills'];
        const sections = messages['sections'];
        assert.ok(typeof pills === 'object' && pills !== null && typeof sections === 'object' && sections !== null);
        assertLabel(Reflect.get(pills, 'blocked'));
        assertLabel(Reflect.get(sections, 'done'));
    }
});


test('reported pane and terminal ownership correct a stale app tab and resolve a lane-less HC index entry', () => {
    const agents = [{ pane: 'agent-pane', address: 't2', tab: doc.tab, status: 'working', title: 'Agent' }];
    const stale = { space: 'space', tab: 'other', pane: null, terminal: 't2' };
    const focus = columnFocus(stale, panes.slice(2), spaces, 'other', agents);
    assert.equal(focus.tab?.id, doc.tab);
    assert.equal(focus.pane?.terminal, 't2');
    const hc = { tab: 'hc:t2', lanes: [] };
    const model = columnOf(focus, [hc], source(null));
    assert.equal(model.recapTab, hc.tab);
    assert.equal(model.lanes, 1);
    const shell = columnFocus({ ...stale, pane: 'p3', terminal: 'shell' }, panes.slice(2), spaces, 'other', agents);
    assert.equal(shell.tab?.id, doc.tab);
    assert.equal(columnOf(shell, [hc], source(null)).recapTab, hc.tab);
});

test('a pasted HC prompt keeps its sender and message while shortening home paths', () => {
    const raw = '<pasted_content id="note">\n<hc from="remote/t2 operator">Review the guide.</hc>\n</pasted_content>';
    assert.deepEqual(promptOf(raw), { sender: 't2', full: 'Review the guide.', preview: 'Review the guide.' });
    assert.equal(unescapeMarkdown('merge\\_requests'), 'merge_requests');
    assert.equal(localPaths(['', 'home', 'example', 'project', 'check.txt'].join('/')), '~/project/check.txt');
});


test('LINKS display readable labels while preserving the original destinations', () => {
    const cases = [
        ['https://example.org/team/app/-/merge\\_requests/42', '!42', 'https://example.org/team/app/-/merge_requests/42'],
        ['https://example.org/team/app/-/commit/abc1234abc1234', 'abc1234', 'https://example.org/team/app/-/commit/abc1234abc1234'],
        ['https://example.org/team/app/-/blob/main/guide.md', 'guide.md', 'https://example.org/team/app/-/blob/main/guide.md'],
        ['https://example.org/team/docs/guide?version=2', 'example.org/…/docs/guide', 'https://example.org/team/docs/guide?version=2'],
    ] as const;
    for (const [input, text, url] of cases) assert.deepEqual(displayLinks(input, [], true).pieces.filter((piece) => piece.text), [{ text, url }]);
    const web = { base: 'https://example.org/team/app', branch: 'main', forge: 'gitlab' } as const;
    const sha = 'abc1234abc1234';
    assert.ok(displayLinks(sha, [web], true).pieces.some((piece) => piece.text === 'abc1234' && piece.url?.endsWith(sha)));
    const file = ['', 'home', 'example', 'project', 'guide.md'].join('/');
    assert.deepEqual(displayLinks(file, [], true), { pieces: [{ text: '~/project/guide.md' }], fileTip: file });
});
