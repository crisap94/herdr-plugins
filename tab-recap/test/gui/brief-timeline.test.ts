import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fleet, patchDoc, type Json } from './support/fixture.ts';
import { reset } from './support/herdr.ts';
import { dataOf } from './support/kit.ts';
import { mount } from './support/mount.ts';
import { loadGui, storage } from './support/register.ts';
import { byId, callsOf, click, hasId, idsOf, press, text } from './support/tree.ts';

interface Clocks {
    clock(ms: number, zone?: string): string;
    day(ms: number, zone?: string): string;
    weekday(ms: number, zone?: string): string;
    hourOf(ms: number, zone?: string): number;
    ago(ms: number): string;
    duration(ms: number): string;
    sizeOf(n: number): string;
}

interface Model {
    briefOf(doc: unknown, seen?: number): { needCards: { id: string | null; text: string }[]; now: string[]; next: string[]; links: unknown[]; decisions: { title: string }[]; events: { sec: string; text: string }[] };
}

const SHOP = 'w1:t1';
const MIN = 60_000;
const clocks = await loadGui<Clocks>('time.js');
const model = await loadGui<Model>('brief-model.js');

type Task = { id: string; name: string; facts: Json[]; regions: Record<string, string[]>; sections: Record<string, string[]> };
const task = (over: Partial<Task>): Task => ({ id: 't', name: 'side', facts: [], regions: {}, sections: {}, ...over });
const docOf = (...tasks: Task[]): { tasks: Task[]; lanes: never[] } => ({ tasks, lanes: [] });
const closedNeed = { id: 'n9', section: 'needs', state: 'closed', text: 'old', firstAt: 1 };

test.beforeEach(() => { reset(); storage.map.clear(); fleet(); });

test('finished needs, now and next items do not come back from the old recap text', () => {
    const doc = docOf(task({ facts: [closedNeed], regions: { needs: [], now: [], next: [], links: [] }, sections: { needs: ['stale'], now: ['stale now'], next: ['stale next'], links: ['stale link'] } }));
    const brief = model.briefOf(doc);
    assert.deepEqual(brief.needCards, []);
    assert.deepEqual(brief.now, []);
    assert.deepEqual(brief.next, []);
    assert.deepEqual(brief.links, []);
});

test('a task with no facts still shows its recap text, and a decision keeps the task prefix', () => {
    const doc = docOf(task({ id: 'a', name: 'alpha', sections: { needs: ['n'], decisions: ['x'] } }), task({ id: 'b', name: 'beta', facts: [closedNeed] }));
    const brief = model.briefOf(doc);
    assert.equal(brief.needCards.length, 1);
    assert.match(brief.needCards[0]?.text ?? '', /alpha.*n$/);
    assert.match(brief.decisions[0]?.title ?? '', /alpha.*x$/);
});

test('times follow the zone of the document whatever the host clock says', () => {
    const at = Date.UTC(2026, 0, 1, 3, 0);
    assert.equal(clocks.clock(at, 'America/Bogota'), '22:00');
    assert.equal(clocks.day(at, 'America/Bogota'), 'Dec 31');
    assert.equal(clocks.weekday(at, 'America/Bogota'), 'Wed');
    assert.equal(clocks.hourOf(at, 'America/Bogota'), 22);
    assert.equal(clocks.clock(Date.UTC(2026, 0, 1, 0, 5), 'UTC'), '00:05');
});

test('a compaction break is put under the day of the document zone, the same day its label shows', async () => {
    type Row = { type: string; label?: string };
    const derive = await loadGui<{ breaksOf: (doc: Json) => Json[]; feed: (events: Json[], breaks: Json[], f: { sections: Set<string>; q: string }, zone?: string) => { rows: Row[] } }>('derive-timeline.js');
    const at = Date.UTC(2026, 0, 1, 3, 0);
    const breaks = derive.breaksOf({ breaks: [{ kind: 'compacted', at, text: 'compacted' }] });
    const { rows } = derive.feed([], breaks, { sections: new Set(), q: '' }, 'America/Bogota');
    assert.deepEqual(rows.map((r) => r.type), ['day', 'break']);
    assert.equal(rows[0]?.label, 'Dec 31 (Wed)');
});

test('an unknown zone falls back to the host clock instead of throwing', () => {
    const at = Date.UTC(2026, 0, 1, 3, 0);
    assert.equal(clocks.clock(at, 'Not/AZone'), '03:00');
    assert.equal(clocks.clock(at), '03:00');
});

test('ages and sizes pick the unit after rounding', () => {
    assert.match(clocks.ago(59.6 * MIN), /1 h/);
    assert.doesNotMatch(clocks.ago(59.6 * MIN), /60/);
    assert.doesNotMatch(clocks.ago(1439.7 * MIN), /24 h/);
    assert.equal(clocks.duration(59.6 * MIN), '1 h');
    assert.equal(clocks.duration(23.7 * 3_600_000), '1 d');
    assert.equal(clocks.sizeOf(999_600), '1M');
});

const manyNeeds = (count: number): void => patchDoc(SHOP, (doc) => {
    const first = (doc['tasks'] as Task[])[0]!;
    const facts = Array.from({ length: count }, (_v, i) => ({ id: `need-${i}`, section: 'needs', state: 'open', text: `Question ${i}`, firstAt: 1_000 + i, why: null }));
    first.facts = facts;
    first.regions = { ...first.regions, needs: facts.map((f) => f.id) };
});

test('a long list of open needs shows the newest few and a more line that opens the rest', async () => {
    manyNeeds(40);
    const view = await mount({ role: 'brief', tab: SHOP });
    const cards = (): string => text(view.render());
    assert.match(cards(), /Question 39/);
    assert.doesNotMatch(cards(), /Question 0\b/);
    assert.match(text(byId(view.render(), 'needs-more')), /32 more/);
    click(byId(view.render(), 'needs-more'), view.cx);
    assert.match(cards(), /Question 0\b/);
    assert.equal(hasId(view.render(), 'needs-more'), false);
});

const sideTask = (side: string, from: number): Task => {
    const ids = Array.from({ length: 8 }, (_v, i) => `${side}-${i}`);
    const facts = ids.map((id, i) => ({ id, section: 'needs', state: 'open', text: `${side} ask ${i}`, firstAt: from + i, why: null }));
    return task({ id: side, name: side, facts, regions: { needs: ids } });
};

test('with several tasks the capped list keeps the newest needs of all of them', async () => {
    patchDoc(SHOP, (doc) => {
        doc['tasks'] = [sideTask('fresh', 5_000), sideTask('stale', 1_000)];
    });
    const view = await mount({ role: 'brief', tab: SHOP });
    const shown = text(view.render());
    assert.match(shown, /fresh ask 7/);
    assert.match(shown, /fresh ask 0/);
    assert.doesNotMatch(shown, /stale ask 7/);
    assert.match(text(byId(view.render(), 'needs-more')), /8 more/);
});

test('a few needs show no more line', async () => {
    manyNeeds(3);
    const view = await mount({ role: 'brief', tab: SHOP });
    assert.equal(hasId(view.render(), 'needs-more'), false);
});

test('a rewritten decision is left out of the timeline events and counts', () => {
    const doc = docOf(task({ facts: [{ id: 'd1', section: 'decisions', state: 'closed', closedWhy: 'rewritten', text: 'old plan', firstAt: 1 }, { id: 'd2', section: 'decisions', state: 'open', text: 'new plan', firstAt: 2 }] }));
    assert.deepEqual(model.briefOf(doc).events.map((e) => e.text), ['new plan']);
});

test('hovering an empty bin shows no card', async () => {
    const view = await mount({ role: 'brief', tab: SHOP });
    press(view.render(), '3', view.cx);
    dataOf(byId(view.render(), 'bin-0')).handlers.get('on_hover')?.(true, view.cx);
    assert.equal(hasId(view.render(), 'hover-card'), false);
    dataOf(byId(view.render(), 'bin-31')).handlers.get('on_hover')?.(true, view.cx);
    assert.equal(hasId(view.render(), 'hover-card'), true);
});

test('a long lane name shrinks and truncates so the meter and percent keep their room', async () => {
    patchDoc(SHOP, (doc) => { ((doc['lanes'] as Json[])[0] as Json)['heading'] = 'x'.repeat(120); });
    const view = await mount({ role: 'brief', tab: SHOP });
    press(view.render(), '4', view.cx);
    const tree = view.render();
    const name = byId(tree, 'lane-name-0');
    assert.deepEqual(callsOf(name, 'min_w'), [[0]]);
    assert.equal(callsOf(name, 'truncate').length, 1);
    assert.equal(callsOf(name, 'flex_1').length, 1);
    assert.equal(callsOf(byId(tree, 'lane-pct-0'), 'flex_none').length, 1);
    assert.ok(idsOf(tree, 'lane-name-').length >= 1);
});
