import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { instant, must, parseDirectory, textOf, type Instant } from '@stateforge-labs/session-ledger';
import { DesktopReads } from '#src/adapters/desktop/expanded.ts';
import { GuiPublisher } from '#src/adapters/desktop/publisher.ts';
import { scopedStore } from '#src/adapters/db/scoped-reads.ts';
import { knownOr } from '#src/ports/guarded-reads.ts';
import type { ScopeId } from '#src/recap/domain/ids.ts';
import type { TabViewRecord } from '#src/ports/tab-views.ts';
import type { Store } from '#src/adapters/db/database.ts';
import { paneId, tabId } from '#test/support/ids.ts';
import { PAIR, PAIR_SESSION, SPLIT_SESSION, factText, readBy, shownFacts, type Reader } from '#test/unify/adoption-world.ts';
import { scopeWorld, scopesOn, type ScopeWorld } from '#test/unify/scope-world.ts';
import { viewTab } from '#test/unify/shared-world.ts';

interface DocTask { readonly id: string; readonly markdown: string; readonly facts: readonly { readonly id: string; readonly text: string; readonly state: string }[] }
interface Doc { readonly tasks: readonly DocTask[] }

const TUI_FACTS = 40;
const DESK_FACTS = 7;

const sourceOf = (world: ScopeWorld, session: string = PAIR_SESSION): string => join(world.dir, 'projects', '-scope', `${session}.jsonl`);

function published(world: ScopeWorld, tab: string): Doc {
    const dir = join(world.dir, 'gui');
    mkdirSync(dir, { recursive: true });
    const now = (): Instant => instant(world.clock.at);
    const reads = new DesktopReads({ store: world.store, dir: must(parseDirectory(dir)), now, republish: (): void => undefined, mode: 'daemon' });
    const steady = (scope: ScopeId, view: TabViewRecord | null): ReturnType<DesktopReads['read']> => ({ ...reads.read(scope, view), plugin: null, zone: textOf('UTC'), locale: 'en' });
    const publisher = new GuiPublisher({ dir: must(parseDirectory(dir)), records: scopedStore(world.store).records, views: world.store.views, now, log: (): void => undefined, reads: steady });
    publisher.publish(tabId(tab));
    return JSON.parse(readFileSync(join(dir, `${encodeURIComponent(tab)}.json`), 'utf8')) as Doc;
}

function ledgerOf(store: Store, tab: string): ReadonlyMap<string, readonly string[]> {
    const scoped = scopedStore(store);
    const recap = knownOr(scoped.records.readRecap(tabId(tab)), null);
    return new Map((recap?.tasks ?? []).map((task) => [task.id, knownOr(scoped.ledger.openOf({ scope: tabId(tab), key: task.id }), []).map((fact) => fact.text).toSorted()]));
}

const openTexts = (task: DocTask): readonly string[] => task.facts.filter((fact) => fact.state === 'open').map((fact) => fact.text).toSorted();

const deskOwn = (): readonly string[] => Array.from({ length: DESK_FACTS }, (_, n) => factText(PAIR.desk, 20, n)).toSorted();

const tuiOwn = (): readonly string[] => Array.from({ length: TUI_FACTS }, (_, n) => factText(PAIR.tui, 10, n)).toSorted();

interface Shape {
    readonly label: string;
    readonly tui: string;
    readonly desk: string;
    readonly third?: string;
}

const SHAPES: readonly Shape[] = [
    { label: 'both tasks unnamed, as on the owner\'s store', tui: '', desk: '' },
    { label: 'both tasks under one name', tui: 'Respeaker', desk: 'Respeaker' },
    { label: 'the names differ', tui: 'Gitops', desk: 'Firmware' },
    { label: 'three readers, all unnamed', tui: '', desk: '', third: '' },
];

const THIRD: Reader = { tab: 'w2R:t1', pane: 'w2R:p1' };
const THIRD_FACTS = 5;

function adopted(shape: Shape): ScopeWorld {
    const world = scopeWorld(scopesOn({ name: `e2e120-${SHAPES.indexOf(shape)}` }));
    const source = sourceOf(world);
    readBy(world.store, source, PAIR.tui, { from: 0, to: 500, minute: 10, facts: TUI_FACTS, name: shape.tui });
    if (shape.third !== undefined) {
        readBy(world.store, source, THIRD, { from: 500, to: 510, minute: 15, facts: THIRD_FACTS, name: shape.third });
    }
    readBy(world.store, source, PAIR.desk, { from: 510, to: 520, minute: 20, facts: DESK_FACTS, name: shape.desk });
    viewTab(world.store, PAIR.desk.tab, PAIR.desk.pane);
    world.recaps.sync(tabId(PAIR.tui.tab), [world.lane({ ...PAIR.tui, workspace: 'w2Q' }, PAIR_SESSION)]);
    world.recaps.sync(tabId(PAIR.desk.tab), [world.lane({ ...PAIR.desk, workspace: 'desk' }, PAIR_SESSION)]);
    return world;
}

const NO_TASK: DocTask = { id: '', markdown: '', facts: [] };

function eachTaskOwnsItsFacts(doc: Doc, ledger: ReadonlyMap<string, readonly string[]>): void {
    assert.deepEqual(doc.tasks.map((task) => task.id), [...ledger.keys()], 'the document lists the scope\'s task ids in order');
    for (const task of doc.tasks) {
        assert.deepEqual(openTexts(task), ledger.get(task.id), `task ${task.id} carries its own open facts`);
    }
    const all = doc.tasks.flatMap(openTexts);
    assert.equal(new Set(all).size, all.length, 'no fact is listed under two tasks');
}

function deskAndTuiApart(doc: Doc): void {
    const holder = doc.tasks.find((task) => openTexts(task).includes(deskOwn()[0] ?? '')) ?? NO_TASK;
    assert.deepEqual(openTexts(holder).filter((text) => text.startsWith(PAIR.desk.tab)), deskOwn(), 'one task holds all of the desktop tab\'s facts');
    assert.ok(!openTexts(holder).some((text) => tuiOwn().includes(text)), 'the desktop tab\'s task holds none of the TUI task\'s facts');
    assert.ok(holder.markdown.includes(deskOwn()[0] ?? '-'), 'its markdown and its facts describe the same task');
    const tui = doc.tasks.find((task) => openTexts(task).includes(tuiOwn()[0] ?? '')) ?? NO_TASK;
    assert.deepEqual(openTexts(tui), tuiOwn(), 'the TUI task carries exactly its own facts');
    assert.notEqual(tui.id, holder.id);
}

describe('the herdr-app document of a session scope lists each task with its own facts', () => {
    for (const shape of SHAPES) {
        test(shape.label, () => {
            const world = adopted(shape);
            try {
                const doc = published(world, PAIR.desk.tab);
                assert.equal(doc.tasks.length, shape.third === undefined ? 2 : 3, 'one document task per scope task');
                eachTaskOwnsItsFacts(doc, ledgerOf(world.store, PAIR.desk.tab));
                const all = doc.tasks.flatMap(openTexts);
                assert.deepEqual(all.toSorted(), [...shownFacts(world.store, PAIR.desk.tab)].toSorted(), 'the document holds the scope\'s whole open set');
                deskAndTuiApart(doc);
                assert.deepEqual(world.store.sessionHistory.sharedFor(tabId(PAIR.desk.tab), [paneId(PAIR.desk.pane)]).flatMap((lane) => lane.origins), [], 'no shared block, only the scope');
            } finally {
                world.done();
            }
        });
    }
});

const OTHER: Reader = { tab: 'w2S:t1', pane: 'w2S:p1' };
const TWO_SESSIONS = { tab: 'tb120000000000000000000000000000b2', a: 't8', b: 't9' } as const;

test('a view of two sessions lists each scope\'s same-named task with its own facts', () => {
    const world = scopeWorld(scopesOn({ name: 'e2e120-two-sessions' }));
    try {
        readBy(world.store, sourceOf(world), PAIR.tui, { from: 0, to: 500, minute: 10, facts: TUI_FACTS, name: '' });
        readBy(world.store, sourceOf(world, SPLIT_SESSION), OTHER, { from: 0, to: 300, minute: 12, facts: THIRD_FACTS, name: '' });
        viewTab(world.store, TWO_SESSIONS.tab, TWO_SESSIONS.a);
        const lanes = [world.lane({ tab: TWO_SESSIONS.tab, pane: TWO_SESSIONS.a, workspace: 'desk' }, PAIR_SESSION), world.lane({ tab: TWO_SESSIONS.tab, pane: TWO_SESSIONS.b, workspace: 'desk' }, SPLIT_SESSION)];
        world.recaps.sync(tabId(TWO_SESSIONS.tab), lanes);
        const doc = published(world, TWO_SESSIONS.tab);
        const ledger = ledgerOf(world.store, TWO_SESSIONS.tab);
        assert.equal(doc.tasks.length, 2);
        assert.equal(new Set(doc.tasks.map((task) => task.id)).size, 2, 'the two scopes\' t1 tasks keep apart ids');
        eachTaskOwnsItsFacts(doc, ledger);
        const other = Array.from({ length: THIRD_FACTS }, (_, n) => factText(OTHER, 12, n)).toSorted();
        assert.deepEqual(doc.tasks.map(openTexts).toSorted((a, b) => a.length - b.length), [other, tuiOwn()]);
    } finally {
        world.done();
    }
});
