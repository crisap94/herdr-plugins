import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { instant, must, parseDirectory, textOf, type Instant } from '@stateforge-labs/session-ledger';
import { DesktopReads } from '#src/adapters/desktop/expanded.ts';
import { fleetFor, serveDesktopWith } from '#src/adapters/desktop/frontend.ts';
import { parseSocketPath } from '#src/adapters/herdr-core/sdk-core.ts';
import { knownOr } from '#src/ports/guarded-reads.ts';
import { messagesFor } from '#src/i18n/index.ts';
import type { SessionHistory, SessionShare } from '#src/ports/session-history.ts';
import { panesOf, withShared } from '#src/recap/application/shared-view.ts';
import { GUI_TAB_LIMIT } from '#src/recap/domain/gui-tab.ts';
import { overlay } from '#test/support/env-overlay.ts';
import { tabId } from '#test/support/ids.ts';
import { BASE_AT, PAIR_ORIGIN, PAIR_ORIGIN_FACTS, PAIR_VIEW, add, crowdFixture, guiRig, manyOps, pairFixture, sharedWorld, sourceOf, spoilOpenFacts, step, withShareSetting, type GuiRig, type SharedWorld } from '#test/unify/shared-world.ts';

interface Section { readonly [name: string]: readonly string[] | string }
interface Task { readonly id: string; readonly name: string; readonly sections: Section; readonly markdown: string; readonly facts: readonly { readonly text: string; readonly section: string }[] }
interface Document { readonly name: string; readonly recapAt: number | null; readonly tasks: readonly Task[] }

const OWN_FACTS = 230;
const long = (n: number): string => `${'own fact text that fills the document '.repeat(95)} ${n}`;
const FIXTURE = join(import.meta.dirname, '..', '..', 'fixtures', 'unify-shared-off-gui.json');

const sharing = (world: SharedWorld, share: SessionShare = 'on'): GuiRig => guiRig(world, { shared: world.store.sessionHistory, messages: messagesFor('en'), share: () => share });

function published(world: SharedWorld, rig: GuiRig): Document {
    rig.publisher.publish(tabId(PAIR_VIEW.tab));
    return JSON.parse(rig.fileOf(PAIR_VIEW.tab)) as Document;
}

const steadyIds = (written: string): string => {
    const seen = new Map<string, string>();
    return written.replace(/fct_[0-9a-z]+/g, (id) => {
        const known = seen.get(id) ?? `fct_${seen.size}`;
        seen.set(id, known);
        return known;
    });
};

test('herdr-app shows the terminal tab\'s open tasks for the same session', () => {
    const world = sharedWorld();
    try {
        pairFixture(world.store);
        const document = published(world, sharing(world));
        assert.deepEqual(document.tasks.map((task) => task.name), ['Desktop review', 'Login flow · from herdr TUI']);
        const [, shared] = document.tasks;
        assert.ok(shared !== undefined);
        const counted = (section: string): number => shared.facts.filter((fact) => fact.section === section).length;
        assert.deepEqual([counted('goal'), counted('needs'), counted('now'), counted('decisions'), counted('next'), counted('rules')], [1, 3, 3, 3, 5, 3]);
        assert.ok(shared.facts.every((fact) => fact.text.startsWith('terminal ')));
        const more = PAIR_ORIGIN_FACTS - shared.facts.length;
        assert.equal(more, 301);
        assert.ok(shared.markdown.endsWith(`and ${more} more in the other view`), shared.markdown);
        const recap = knownOr(world.store.records.readRecap(tabId(PAIR_VIEW.tab)), null);
        assert.ok(recap !== null);
        const composed = withShared(recap, world.store.sessionHistory.sharedFor(tabId(PAIR_VIEW.tab), panesOf(recap, world.store.views.readTab(tabId(PAIR_VIEW.tab)))), messagesFor('en'), 'on');
        assert.equal(composed.tasks[1]?.markdown, shared.markdown);
        const index = JSON.parse(readFileSync(join(sharing(world).dir, 'index.json'), 'utf8')) as { tabs: readonly { tab: string; name: string }[] };
        assert.deepEqual(index.tabs.map((row) => [row.tab, row.name]), [[PAIR_VIEW.tab, 'Desktop review']]);
    } finally {
        world.done();
    }
});

test('a new herdr-app view with no own run is named from the session\'s task', () => {
    const world = sharedWorld();
    try {
        pairFixture(world.store, { desktopRun: false });
        const document = published(world, sharing(world));
        assert.equal(document.name, 'Login flow · from herdr TUI');
        assert.equal(document.recapAt, null);
        assert.deepEqual(document.tasks.map((task) => task.name), ['Login flow · from herdr TUI']);
    } finally {
        world.done();
    }
});

test('a document at the size limit keeps every own task', () => {
    const world = sharedWorld();
    try {
        const originOps = manyOps('terminal').map((op) => (op.op === 'add' ? Object.assign({}, op, { text: textOf(long(0).replace('own', op.text)) }) : op));
        pairFixture(world.store, { ownOps: Array.from({ length: OWN_FACTS }, (_, n) => add(n % 2 === 0 ? 'needs' : 'next', long(n))), originOps });
        const plainRig = sharing(world, 'off');
        const own = plainRig.publisher.document(tabId(PAIR_VIEW.tab));
        assert.ok(own !== null);
        const ownSize = Buffer.byteLength(JSON.stringify(own));
        const whole = sharing(world).publisher.document(tabId(PAIR_VIEW.tab));
        assert.ok(whole !== null);
        assert.ok(ownSize <= GUI_TAB_LIMIT, `own ${ownSize}`);
        assert.ok(Buffer.byteLength(JSON.stringify(whole)) > GUI_TAB_LIMIT, 'the shared block pushes the document over the limit');
        const rig = sharing(world);
        const document = published(world, rig);
        assert.deepEqual(document.tasks.map((task) => task.name), ['Desktop review']);
        assert.deepEqual(JSON.parse(JSON.stringify(document.tasks[0])), JSON.parse(JSON.stringify(own.tasks[0])));
        assert.deepEqual(rig.logged, [`gui: tab ${PAIR_VIEW.tab} dropped 1 shared tasks to fit`]);
    } finally {
        world.done();
    }
});

test('an origin tab with no tab_host row is named by its id', () => {
    const world = sharedWorld();
    try {
        pairFixture(world.store);
        step(world.store, { tab: 'w29:t1', at: BASE_AT - 5_000_000, lanes: [{ pane: 'w29:p1', source: sourceOf('-home-u-other'), cursor: 90_000_000 }], tasks: [{ key: 'side', name: 'Side work', ops: [add('now', 'second terminal origin')] }] });
        const document = published(world, sharing(world));
        assert.deepEqual(document.tasks.map((task) => task.name), ['Desktop review', 'Login flow · from herdr TUI', 'Side work · from w29:t1']);
        assert.equal(world.store.tabHosts.ownerOf(tabId('w29:t1')), null);
        assert.equal(world.store.tabHosts.ownerOf(tabId(PAIR_ORIGIN.tab)), 'terminal');
    } finally {
        world.done();
    }
});

test('off gives today\'s document', () => {
    const world = sharedWorld();
    try {
        pairFixture(world.store);
        const rig = sharing(world, 'off');
        rig.publisher.publish(tabId(PAIR_VIEW.tab));
        assert.equal(steadyIds(rig.fileOf(PAIR_VIEW.tab)), readFileSync(FIXTURE, 'utf8'));
        const on = sharing(world, 'on');
        on.publisher.publish(tabId(PAIR_VIEW.tab));
        assert.notEqual(steadyIds(on.fileOf(PAIR_VIEW.tab)), readFileSync(FIXTURE, 'utf8'));
    } finally {
        world.done();
    }
});

function daemonDocument(world: SharedWorld, setting: string): Document {
    const dir = join(world.dir, `daemon-${setting}`);
    const restore = overlay({ TAB_RECAP_STATE: world.dir, TAB_RECAP_GUI_DIR: dir, TAB_RECAP_API: 'off', TAB_RECAP_SESSION_SHARE: setting });
    try {
        const fleet = fleetFor(must(parseSocketPath(join(world.dir, 'none.sock'))), null);
        const serving = serveDesktopWith({ store: world.store, fleet, log: (): void => undefined, flush: (): Promise<void> => Promise.resolve(), gate: () => 'present', time: { clock: { now: (): Instant => instant(world.clock.at) } } });
        serving.publish(tabId(PAIR_VIEW.tab));
        serving.close();
        return JSON.parse(readFileSync(join(dir, 'gui', `${encodeURIComponent(PAIR_VIEW.tab)}.json`), 'utf8')) as Document;
    } finally {
        restore();
    }
}

test('the daemon\'s own publisher honours TAB_RECAP_SESSION_SHARE', () => {
    const world = sharedWorld();
    try {
        pairFixture(world.store);
        assert.deepEqual(daemonDocument(world, 'off').tasks.map((task) => task.name), ['Desktop review']);
        assert.deepEqual(daemonDocument(world, 'on').tasks.map((task) => task.name), ['Desktop review', 'Login flow · from herdr TUI']);
    } finally {
        world.done();
    }
});

test('the document lists at most three origins with two tasks each', () => {
    const world = sharedWorld();
    try {
        crowdFixture(world.store);
        const names = published(world, sharing(world)).tasks.map((task) => task.name);
        assert.deepEqual(names, ['Desktop review', ...['Crowd one A', 'Crowd one B', 'Crowd two', 'Crowd three'].map((name) => `${name} · from herdr TUI`)]);
        assert.ok(!names.some((name) => name.startsWith('Login flow') || name.startsWith('Crowd one C')));
    } finally {
        world.done();
    }
});

test('a bad row in the other tab still publishes the view\'s own document', () => {
    const world = sharedWorld();
    try {
        pairFixture(world.store);
        spoilOpenFacts(world.store, PAIR_ORIGIN.tab);
        const rig = sharing(world);
        const document = published(world, rig);
        assert.deepEqual(document.tasks.map((task) => task.name), ['Desktop review']);
        assert.deepEqual(rig.logged.filter((line) => line.includes('not published')), []);
    } finally {
        world.done();
    }
});

test('the herdr-app expanded read honours the off setting and does not look', () => {
    const world = sharedWorld();
    try {
        pairFixture(world.store);
        const calls: string[] = [];
        const spy: SessionHistory = { sharedFor: (view, panes) => { calls.push(view); return world.store.sessionHistory.sharedFor(view, panes); } };
        const tab = tabId(PAIR_VIEW.tab);
        const names = (): readonly string[] => {
            const reads = new DesktopReads({ store: { ...world.store, sessionHistory: spy }, dir: must(parseDirectory(join(world.dir, 'gui'))), now: (): Instant => instant(world.clock.at), republish: (): void => undefined, mode: 'daemon' });
            return reads.read(tab, world.store.views.readTab(tab)).expanded?.tasks.map((task) => task.name) ?? [];
        };
        assert.deepEqual(withShareSetting('on', names), ['Desktop review', 'Login flow · from herdr TUI']);
        assert.equal(calls.length, 1);
        assert.deepEqual(withShareSetting('off', names), ['Desktop review']);
        assert.equal(calls.length, 1);
    } finally {
        world.done();
    }
});
