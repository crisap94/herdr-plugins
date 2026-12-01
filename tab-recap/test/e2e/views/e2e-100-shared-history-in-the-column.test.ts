import { test } from 'node:test';
import assert from 'node:assert/strict';
import { instant, must, parseCount, textOf, type Text } from '@stateforge-labs/session-ledger';
import { plain } from '@stateforge-labs/recap-view/unstable/wrap.ts';
import type { Store } from '#src/adapters/db/database.ts';
import { expandedScreen } from '#src/column/expanded-modal.ts';
import { loadSettings, type Settings } from '#src/daemon/config.ts';
import { frameSource, type Screen } from '#src/daemon/view/frames.ts';
import { glowCache } from '#src/daemon/view/glow-cache.ts';
import { messagesFor } from '#src/i18n/index.ts';
import { NO_SESSION_HISTORY, type SessionShare, type SharedTask } from '#src/ports/session-history.ts';
import { ExpandedModel, type ExpandedDeps } from '#src/recap/application/expanded-view.ts';
import type { Role } from '#src/wire/view/protocol.ts';
import { paneId, tabId } from '#test/support/ids.ts';
import { dumpOf } from '#test/unify/store-dump.ts';
import { MIRROR_ORIGIN, MIRROR_VIEW, PAIR_ORIGIN, PAIR_VIEW, mirroredPair, pairFixture, sharedWorld, spoilOpenFacts, withShareSetting, type SharedWorld } from '#test/unify/shared-world.ts';

const noGlow = glowCache(async (): Promise<Text | null> => null);

const screenOf = (tab: string, role: Role = 'column'): Screen => ({ role, tab: tabId(tab), cols: must(parseCount(160)), rows: must(parseCount(400)), style: plain, scroll: must(parseCount(0)) });

function linesOf(world: SharedWorld, tab: string, config: Settings, store: Store = world.store, role: Role = 'column'): readonly string[] {
    const source = frameSource({ store, glow: noGlow, clock: { now: () => instant(world.clock.at) }, version: () => null, config: () => config });
    return source.lines(screenOf(tab, role)).lines;
}

const depsOf = (store: Store): ExpandedDeps => ({
    records: store.records, ledger: store.ledger, stories: store.stories, session: store.session, autocompact: store.decisions, boundaries: store.boundaries, requests: store.requests, edits: () => [],
});

const originTask = (store: Store, view: string, pane: string): SharedTask => {
    const task = store.sessionHistory.sharedFor(tabId(view), [paneId(pane)]).flatMap((lane) => lane.origins.flatMap((origin) => origin.tasks))[0];
    assert.ok(task !== undefined, 'the view has a shared task');
    return task;
};

function storied(store: Store, tab: string, key: string, story: string, at: number): void {
    store.db.prepare('UPDATE task SET story_text = ?, story_at = ? WHERE tab_id = ? AND key = ?').run(story, at, tab, key);
}

test('a new TUI view of a session followed in herdr-app shows its open tasks', () => {
    const world = sharedWorld();
    try {
        mirroredPair(world.store);
        const lines = linesOf(world, MIRROR_VIEW.tab, loadSettings());
        const text = lines.join('\n');
        assert.ok(text.includes('· from herdr-app'), text);
        const open = world.store.ledger.openOf({ scope: tabId(MIRROR_ORIGIN.tab), key: textOf('desk') });
        const known = Array.isArray(open) ? open.map((fact) => fact.text) : [];
        assert.equal(known.length, 6);
        const shown = lines.flatMap((line) => line.match(/desktop [a-z]+ \d{3}/g) ?? []);
        assert.ok(shown.length > 0, text);
        assert.deepEqual(shown.filter((fact) => !known.includes(textOf(fact))), []);
    } finally {
        world.done();
    }
});

test('the expanded view shows the shared facts and story and never asks to curate them', () => {
    const world = sharedWorld();
    try {
        pairFixture(world.store);
        storied(world.store, PAIR_VIEW.tab, 'desk', 'the desktop tab reviews the login copy', world.clock.at);
        storied(world.store, PAIR_ORIGIN.tab, 'login', 'the terminal tab built the login flow', world.clock.at - 600_000);
        const task = originTask(world.store, PAIR_VIEW.tab, PAIR_VIEW.pane);
        const before = dumpOf(world.path).tables['request'];
        const model = new ExpandedModel({ ...depsOf(world.store), shared: world.store.sessionHistory, messages: messagesFor('en'), share: (): SessionShare => 'on' });
        const read = model.read(tabId(PAIR_VIEW.tab), world.store.views.readTab(tabId(PAIR_VIEW.tab)), instant(world.clock.at));
        assert.deepEqual(read.tasks.map((each) => each.name), ['Desktop review', 'Login flow · from herdr TUI']);
        const shared = read.tasks[1];
        assert.ok(shared !== undefined);
        assert.deepEqual(shared.facts.map((fact) => fact.text), task.facts.map((fact) => fact.text));
        assert.equal(shared.story?.text, 'the terminal tab built the login flow');
        assert.equal(shared.curating, false);
        const screen = expandedScreen(world.store)({ tab: world.store.views.readTab(tabId(PAIR_VIEW.tab)), recap: null, notes: new Map(), warnings: [], now: instant(world.clock.at), messages: messagesFor('en'), version: null, compactHint: null, compactions: [], style: plain }, 160);
        assert.ok(screen.join('\n').includes('Login flow · from herdr TUI'));
        assert.deepEqual(dumpOf(world.path).tables['request'], before);
    } finally {
        world.done();
    }
});

test('turning it off restores the frame', () => {
    const world = sharedWorld();
    try {
        pairFixture(world.store);
        const on = linesOf(world, PAIR_VIEW.tab, loadSettings());
        assert.ok(on.join('\n').includes('· from herdr TUI'));
        const off = linesOf(world, PAIR_VIEW.tab, { ...loadSettings(), sessionShare: 'off' });
        const raw = linesOf(world, PAIR_VIEW.tab, loadSettings(), { ...world.store, sessionHistory: NO_SESSION_HISTORY });
        assert.deepEqual(off, raw);
        assert.ok(!off.join('\n').includes('· from '));
    } finally {
        world.done();
    }
});

test('the expanded model ignores nothing when off', () => {
    const world = sharedWorld();
    try {
        pairFixture(world.store);
        const tab = tabId(PAIR_VIEW.tab);
        const view = world.store.views.readTab(tab);
        const now = instant(world.clock.at);
        const off = new ExpandedModel({ ...depsOf(world.store), shared: world.store.sessionHistory, messages: messagesFor('en'), share: (): SessionShare => 'off' }).read(tab, view, now);
        const bare = new ExpandedModel(depsOf(world.store)).read(tab, view, now);
        assert.deepEqual(off.tasks, bare.tasks);
        assert.deepEqual(off.tasks.map((each) => each.name), ['Desktop review']);
        assert.ok(off.tasks.every((each) => !each.name.includes('· from ')));
    } finally {
        world.done();
    }
});

test('a bad row in the other tab leaves the view\'s own frame', () => {
    const world = sharedWorld();
    try {
        pairFixture(world.store);
        spoilOpenFacts(world.store, PAIR_ORIGIN.tab);
        const lines = linesOf(world, PAIR_VIEW.tab, loadSettings());
        assert.deepEqual(lines, linesOf(world, PAIR_VIEW.tab, loadSettings(), { ...world.store, sessionHistory: NO_SESSION_HISTORY }));
        assert.ok(lines.join('\n').includes('owner picks the login copy'), lines.join('\n'));
    } finally {
        world.done();
    }
});

test('the column\'s expanded view honours the off setting', () => {
    const world = sharedWorld();
    try {
        pairFixture(world.store);
        const column = { tab: world.store.views.readTab(tabId(PAIR_VIEW.tab)), recap: null, notes: new Map(), warnings: [], now: instant(world.clock.at), messages: messagesFor('en'), version: null, compactHint: null, compactions: [], style: plain };
        const bare = expandedScreen({ ...world.store, sessionHistory: NO_SESSION_HISTORY })(column, 160);
        assert.ok(withShareSetting('on', () => expandedScreen(world.store)(column, 160)).join('\n').includes('· from herdr TUI'));
        const off = withShareSetting('off', () => expandedScreen(world.store)(column, 160));
        assert.deepEqual(off, bare);
        assert.ok(!off.join('\n').includes('· from '));
    } finally {
        world.done();
    }
});
