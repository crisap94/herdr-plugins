import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MESSAGES } from 'herdr-desktop-mods/tab-recap/catalog';
import { columnFocus, columnOf, columnRecap, columnShown } from '../mods/tab-recap/column-model.js';

const spaces = [{ id: 's1', tabs: [{ id: 'first', name: 'First tab' }, { id: 'second', name: 'Second tab' }] }];
const panes = [
    { pane: 'p1', tab: 'first', terminal: 't1', status: 'blocked', title: 'Claude' },
    { pane: 'p2', tab: 'first', terminal: 'remote/t2', status: 'working', title: 'Codex' },
    { pane: 'p3', tab: 'second', terminal: 't3', status: 'idle', title: 'Claude' },
    { pane: 'p4', tab: 'first', terminal: 't4', status: null, title: 'Shell' },
    { pane: 'p5', tab: 'first', terminal: 't5', status: null, program: { agent: true, name: 'Agent' } },
];
const focus = (tab: string, pane: string | null): ReturnType<typeof columnFocus> => columnFocus({ space: 's1', tab, pane }, panes, spaces);
const fromIndex = (recap: ReturnType<typeof columnRecap>): NonNullable<Parameters<typeof columnOf>[2]> => ({ indexState: 'ready', daemon: 'running', recap });

const rows = [{
    tab: 'first', hintPercent: 40, recapAt: 20, lanes: [
        { terminal: 't1', name: 'Claude Code', contextPercent: 25, status: 'idle' },
        { terminal: 'remote/t2', name: 'Codex', contextPercent: 60, status: 'working' },
    ],
}];
const fact = (id: string, firstAt: number, state = 'open', closedWhy: string | null = null): { id: string; firstAt: number; text: string; state: string; closedWhy: string | null } =>
    ({ id, firstAt, text: id, state, closedWhy });
const doc = {
    tab: 'first', version: 2, compactHint: 40,
    lanes: [{ pane: 't1', agent: 'claude', contextPercent: 24, status: 'working', compaction: { hint: { percent: 45 } } }, { pane: 'remote/t2', agent: 'codex' }],
    groups: [{ task: 'one', lanes: ['t1'] }, { task: 'two', lanes: ['remote/t2'] }, { task: null, lanes: ['t5'] }],
    tasks: [
        {
            id: 'one',
            sections: { goal: 'Ship the recap', done: ['newest done', 'second done', 'third done', 'old done'] },
            regions: { needs: ['answered', 'choose color'], now: ['working now'], next: ['verify'], decisions: ['old', 'latest', 'earliest', 'recent', 'rewritten'], links: ['read docs'] },
            facts: [fact('choose color', 1), fact('answered', 2, 'closed'), fact('working now', 2), fact('verify', 2), fact('latest', 8), fact('old', 4),
                fact('earliest', 3), fact('recent', 6), fact('rewritten', 9, 'closed', 'rewritten'), fact('read docs', 1)],
        },
        { id: 'two', sections: { goal: 'Review the manuals' } },
    ],
};

test('focus selects the matching terminal and recap task, even between panes in one tab', () => {
    const first = columnOf(focus('first', 'p1'), rows, fromIndex(columnRecap(doc, 't1')));
    assert.equal(first.status, 'blocked');
    assert.equal(first.agent, 'Claude Code');
    assert.equal(first.context, 25);
    assert.equal(first.hint, 45);
    assert.equal(columnOf(focus('first', 'p2'), rows, fromIndex(columnRecap(doc, 't1'))).empty, 'loading');
    const second = columnOf(focus('first', 'p2'), rows, fromIndex(columnRecap(doc, 'remote/t2')));
    assert.deepEqual(second.sections, [{ key: 'goal', lines: ['Review the manuals'] }]);
    assert.equal(second.context, 60);
    assert.equal(second.hint, 40);
    const switched = columnOf(focus('second', 'p3'), rows, fromIndex(columnRecap(doc, 't1')));
    assert.equal(switched.tab?.name, 'Second tab');
    assert.equal(switched.empty, 'unfollowed');
    assert.equal(switched.context, null);
});

test('Needs you is first, closed needs are excluded, and Done and Decisions are capped at three', () => {
    const model = columnOf(focus('first', 'p1'), rows, fromIndex(columnRecap(doc, 't1')));
    assert.deepEqual(model.sections, [
        { key: 'needs', lines: ['choose color'] },
        { key: 'goal', lines: ['Ship the recap'] },
        { key: 'now', lines: ['working now'] },
        { key: 'next', lines: ['verify'] },
        { key: 'done', lines: ['newest done', 'second done', 'third done'] },
        { key: 'decisions', lines: ['latest', 'recent', 'old'] },
        { key: 'links', lines: ['read docs'] },
    ]);
});

test('an unfocused pane and a shell have no agent, and a loose agent in an indexed tab has no assigned recap', () => {
    assert.equal(columnOf(focus('first', null), rows, null).empty, 'noAgent');
    assert.equal(columnOf(focus('second', 'p1'), rows, null).empty, 'noAgent');
    assert.equal(columnOf(focus('first', 'p4'), rows, fromIndex(columnRecap(doc, 't1'))).empty, 'noAgent');
    assert.equal(columnOf(focus('first', 'p5'), rows, fromIndex(columnRecap(doc, 't5'))).empty, 'noRecap');
});

test('only a readable index can distinguish an untracked agent from an indexed tab without a recap', () => {
    const target = focus('first', 'p1');
    const indexed = [{ tab: 'first', recapAt: null, lanes: [] }];
    const empty = { tab: 'first', terminal: 't1', sections: [], hint: null, lane: null };
    assert.equal(columnOf(target, [], fromIndex(null)).empty, 'unfollowed');
    assert.equal(columnOf(target, indexed, fromIndex({ ...empty, state: 'missing' })).empty, 'noRecap');
    assert.equal(columnOf(target, indexed, fromIndex({ ...empty, state: 'unreadable' })).empty, 'unreadable');
    assert.equal(columnOf(target, indexed, fromIndex({ ...empty, state: 'newer' })).empty, 'newer');
    assert.equal(columnOf(target, indexed, fromIndex(null)).empty, 'loading');
    assert.equal(columnOf(target, [], null).empty, 'loading');
    assert.equal(columnOf(target, [], { ...fromIndex(null), indexState: 'loading' }).empty, 'loading');
    for (const indexState of ['missing', 'unreadable'] as const) {
        assert.equal(columnOf(target, [], { ...fromIndex(null), indexState }).empty, 'down');
    }
    assert.equal(columnOf(target, rows, { ...fromIndex(null), daemon: 'down' }).empty, 'down');
});

test('the column keeps usable file fallback data when the API is down', () => {
    const source = { ...fromIndex(columnRecap(doc, 't1')), daemon: 'down' } as const;
    assert.equal(columnOf(focus('first', 'p1'), rows, source).empty, null);
    assert.equal(columnOf(focus('first', 'p1'), [], source).empty, 'down');
});

test('legacy sections work and long lines are clamped', () => {
    const legacy = { tab: 'first', version: 1, lanes: [{ pane: 't1' }], tasks: [{ sections: { goal: '𐐀'.repeat(300), needs: ['Choose\na\nlabel'] } }] };
    const model = columnOf(focus('first', 'p1'), rows, fromIndex(columnRecap(legacy, 't1')));
    assert.deepEqual(model.sections, [{ key: 'needs', lines: ['Choose a label'] }, { key: 'goal', lines: [`${'𐐀'.repeat(219)}…`] }]);
    assert.equal(columnRecap(legacy, 'remote/t2')?.sections.length, 0);
});

test('shared-session facts supply the goal and newest completions when plain sections are empty', () => {
    const shared = {
        ...doc,
        groups: [{ task: 'native', lanes: ['t1'] }, { task: 'shared', lanes: ['t1'] }],
        tasks: [
            { id: 'native', sections: {} },
            {
                id: 'shared', sections: {}, regions: { goal: ['Shared goal'] },
                facts: [
                    fact('Shared goal', 1),
                    { ...fact('Earlier completion', 2), section: 'done', lastAt: 2 },
                    { ...fact('Latest completion', 1), section: 'done', lastAt: 4 },
                ],
            },
        ],
    };
    assert.deepEqual(columnRecap(shared, 't1')?.sections, [
        { key: 'goal', lines: ['Shared goal'] },
        { key: 'done', lines: ['Latest completion', 'Earlier completion'] },
    ]);
});

test('the chip only follows the column in a visible layout branch', () => {
    const column = { id: 'tab-recap-column', content: { mod: 'tab-recap', props: { role: 'column' } } };
    assert.equal(columnShown({ children: [column] }), true);
    assert.equal(columnShown({ children: [{ ...column, hidden: true }] }), false);
    assert.equal(columnShown({ children: [{ hidden: true, children: [column] }] }), false);
    assert.equal(columnShown({ type: 'stack', active: 'shell', children: [column, { id: 'shell' }] }), false);
    assert.equal(columnShown({ type: 'stack', active: column.id, children: [column, { id: 'shell' }] }), true);
});

test('column labels and empty states exist in English and Spanish', () => {
    for (const language of ['en', 'es'] as const) {
        const messages = MESSAGES[language];
        assert.ok(messages);
        const column = messages['column'];
        assert.ok(typeof column === 'object' && column !== null);
        assert.deepEqual(Object.keys(column).toSorted(), ['goal', 'links', 'loading', 'noAgent', 'openBrief', 'unfollowed']);
        assert.ok(Object.values(column).every((label) => typeof label === 'string' && label.length > 0));
        for (const key of ['noRecap', 'down', 'unreadable', 'older', 'now', 'next', 'decisions']) {
            assert.equal(typeof messages[key], 'string');
        }
        assert.ok(messages['pills'] && Object.hasOwn(messages['pills'], 'blocked'));
        assert.ok(messages['sections'] && Object.hasOwn(messages['sections'], 'done'));
    }
});
