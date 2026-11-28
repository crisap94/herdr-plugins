import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanSections, forbiddenIn, forbiddenPatternsOf, instant, NO_SECTIONS, sectionsOfOpen, textOf } from '@stateforge-labs/session-ledger';
import { factOf } from '@stateforge-labs/session-ledger/testkit';

const FORBIDDEN = forbiddenPatternsOf({ words: [textOf('gizmos?'), textOf('widget')], phrases: [textOf('blue sprocket')] });
const NOTHING = textOf('');

test('a line with a refused word or phrase is named, unless the conversation uses it', () => {
    assert.deepEqual(forbiddenIn(textOf('fix the gizmo'), NOTHING, FORBIDDEN), ['gizmo']);
    assert.deepEqual(forbiddenIn(textOf('the blue sprocket and a widget'), NOTHING, FORBIDDEN), ['blue sprocket', 'widget']);
    assert.deepEqual(forbiddenIn(textOf('fix the gizmo'), textOf('the gizmos broke'), FORBIDDEN), []);
    assert.deepEqual(forbiddenIn(textOf('the Blue Sprocket'), textOf('a blue sprocket'), FORBIDDEN), []);
    assert.deepEqual(forbiddenIn(textOf('fix the build'), NOTHING, FORBIDDEN), []);
});

test('an empty vocabulary refuses nothing', () => {
    const none = forbiddenPatternsOf({ words: [], phrases: [] });
    assert.deepEqual(forbiddenIn(textOf('fix the gizmo and the blue sprocket'), NOTHING, none), []);
    assert.equal(cleanSections({ ...NO_SECTIONS, goal: textOf('Reduce the widget noise') }, NOTHING, none).goal, 'Reduce the widget noise');
});

test('sections keep the lines that pass, and a refused goal is left out', () => {
    const sections = { ...NO_SECTIONS, goal: textOf('Ship the cart'), decisions: [textOf('Keep SQLite'), textOf('The widget shows 3 lines')], next: [textOf('Ask the gizmo')], rules: [textOf('Never push to main')] };
    assert.deepEqual(cleanSections(sections, NOTHING, FORBIDDEN), { ...NO_SECTIONS, goal: 'Ship the cart', decisions: ['Keep SQLite'], rules: ['Never push to main'] });
    assert.deepEqual(cleanSections(sections, textOf('the gizmo'), FORBIDDEN).next, ['Ask the gizmo']);
    assert.equal(cleanSections({ ...NO_SECTIONS, goal: textOf('Reduce the widget noise') }, NOTHING, FORBIDDEN).goal, '');
});

test('open facts become sections, newest first, capped, and closed facts are left out', () => {
    const open = [
        factOf('a', { section: 'goal', text: textOf('Old goal'), lastAt: instant(1) }),
        factOf('b', { section: 'goal', text: textOf('New goal'), lastAt: instant(2) }),
        factOf('c', { section: 'next', text: textOf('first'), lastAt: instant(3) }),
        factOf('d', { section: 'next', text: textOf('second'), lastAt: instant(4) }),
        factOf('e', { section: 'next', text: textOf('gone'), lastAt: instant(5), state: 'closed' }),
    ];
    const sections = sectionsOfOpen(open);
    assert.equal(sections.goal, 'New goal');
    assert.deepEqual(sections.next, ['second', 'first']);
    assert.equal(sectionsOfOpen([]).goal, '');
});
