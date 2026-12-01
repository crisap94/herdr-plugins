import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { cursorOf, instant, must, parseDirectory, sourcePathOf, textOf, usdOf } from '@stateforge-labs/session-ledger';
import type { Instant, Operation, Section, SessionCursor } from '@stateforge-labs/session-ledger';
import { storeOver, type Store } from '#src/adapters/db/database.ts';
import { openDatabase } from '#src/adapters/db/open.ts';
import { MIGRATIONS } from '#src/adapters/db/schema/index.ts';
import type { RecapHostName } from '#src/ports/recap-host.ts';
import type { TabViewRecord } from '#src/ports/tab-views.ts';
import { DesktopReads } from '#src/adapters/desktop/expanded.ts';
import { GuiPublisher, type GuiPublisherDeps } from '#src/adapters/desktop/publisher.ts';
import type { GuiReads } from '#src/recap/application/gui-tab-reads.ts';
import type { ScopeId } from '#src/recap/domain/ids.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { agentKind, paneId, tabId } from '#test/support/ids.ts';
import { recordOps, scratchDir } from '#test/db/support.ts';
import { DESKTOP_ONE } from './prompt-world.ts';

export const SESSION = '2653579c-1111-2222-3333-444455556666';
export const OTHER_SESSION = '0ddba11c-1111-2222-3333-444455556666';
export const sourceOf = (dir: string, session: string = SESSION): string => `/home/u/.claude/projects/${dir}/${session}.jsonl`;
export const SPLIT_DESKTOP = 'tb000000000000000000000000000000e2';
export const BASE_AT = Date.parse('2026-11-20T10:00:00Z');

export interface SharedWorld {
    readonly dir: string;
    readonly path: string;
    readonly store: Store;
    readonly clock: { at: number };
    tick(): void;
    done(): void;
}

export function sharedWorld(name: string = 'shared'): SharedWorld {
    const dir = scratchDir(name);
    const path = join(dir, 'tab-recap.db');
    const opened = openDatabase(fsPathOf(path), MIGRATIONS);
    if (opened.kind !== 'ready') {
        throw new Error(`the fixture store is ${opened.kind}`);
    }
    const clock = { at: BASE_AT };
    const store = storeOver(opened.db, { now: (): Instant => instant(clock.at) });
    return {
        dir, path, store, clock,
        tick: (): void => { clock.at += 60_000; },
        done: (): void => { store.close(); rmSync(dir, { recursive: true, force: true }); },
    };
}

export const add = (section: Section, text: string): Operation => ({ op: 'add', section, text: textOf(text), why: section === 'decisions' ? textOf(`why ${text}`) : null, ref: null, at: null, agent: null });

export interface Step {
    readonly tab: string;
    readonly at: number;
    readonly lanes: readonly { readonly pane: string; readonly source: string; readonly cursor: number }[];
    readonly tasks?: readonly { readonly key: string; readonly name: string; readonly panes?: readonly string[]; readonly ops: readonly Operation[] }[];
}

const cursorFor = (lane: Step['lanes'][number]): SessionCursor => ({
    key: paneId(lane.pane), agent: agentKind('claude'), transcript: sourcePathOf(lane.source), cursor: cursorOf(lane.cursor), tail: textOf(`tail-${lane.cursor}`), title: null, lastPrompt: null, harnessRecap: null,
});

export function step(store: Store, one: Step): void {
    const tasks = one.tasks ?? [];
    recordOps(store, {
        scope: tabId(one.tab), at: instant(one.at), cause: 'requested', backend: textOf('claude'), language: textOf('en'), costUsd: usdOf(0), error: null,
        sessions: one.lanes.map(cursorFor),
        tasks: tasks.map((task) => ({ id: textOf(task.key), name: textOf(task.name), sessions: (task.panes ?? one.lanes.map((lane) => lane.pane)).map(paneId) })),
        ops: tasks.map((task) => ({ task: textOf(task.key), ops: task.ops })),
    });
}

export function follow(store: Store, tab: string, at: number, lanes: Step['lanes']): void {
    store.records.advance({ scope: tabId(tab), at: instant(at), error: null, sessions: lanes.map(cursorFor) });
}

export function viewTab(store: Store, tab: string, pane: string, at: number = BASE_AT): void {
    store.views.writeTab({ tab: tabId(tab), column: null, lanes: [{ pane: paneId(pane), agent: agentKind('claude'), status: textOf('idle'), title: textOf(`${tab} lane`), cwd: textOf('/w/repo') }], at: instant(at) });
}

export const claim = (store: Store, tab: string, host: RecapHostName): void => { store.tabHosts.claim(tabId(tab), host); };

const SPREAD: readonly (readonly [Section, number])[] = [['goal', 1], ['now', 63], ['needs', 60], ['decisions', 60], ['next', 75], ['rules', 60]];

export const PAIR_ORIGIN_FACTS = SPREAD.reduce((sum, [, n]) => sum + n, 0);

export const manyOps = (prefix: string, spread: readonly (readonly [Section, number])[] = SPREAD): readonly Operation[] =>
    spread.flatMap(([section, n]) => Array.from({ length: n }, (_, i) => add(section, `${prefix} ${section} ${String(i + 1).padStart(3, '0')}`)));

export const PAIR_ORIGIN = { tab: 'w2Q:t1', pane: 'w2Q:p1' } as const;
export const PAIR_VIEW = { tab: DESKTOP_ONE, pane: 't19' } as const;

export function pairFixture(store: Store, options: { readonly desktopRun?: boolean; readonly ownOps?: readonly Operation[]; readonly originOps?: readonly Operation[] } = {}): void {
    const source = sourceOf('-home-u-shop');
    step(store, { tab: PAIR_ORIGIN.tab, at: BASE_AT - 7_200_000, lanes: [{ pane: PAIR_ORIGIN.pane, source, cursor: 114_551_383 }], tasks: [{ key: 'login', name: 'Login flow', ops: options.originOps ?? manyOps('terminal') }] });
    claim(store, PAIR_ORIGIN.tab, 'terminal');
    viewTab(store, PAIR_ORIGIN.tab, PAIR_ORIGIN.pane);
    const lanes = [{ pane: PAIR_VIEW.pane, source, cursor: 115_232_007 }];
    if (options.desktopRun === false) {
        follow(store, PAIR_VIEW.tab, BASE_AT - 3_600_000, lanes);
    } else {
        step(store, { tab: PAIR_VIEW.tab, at: BASE_AT - 3_600_000, lanes, tasks: [{ key: 'desk', name: 'Desktop review', ops: options.ownOps ?? [add('needs', 'owner picks the login copy')] }] });
    }
    claim(store, PAIR_VIEW.tab, 'desktop');
    viewTab(store, PAIR_VIEW.tab, PAIR_VIEW.pane);
}

export const CROWD: readonly (readonly [string, number, readonly string[]])[] = [
    ['w31:t1', 118_000_000, ['Crowd one A', 'Crowd one B', 'Crowd one C']],
    ['w32:t1', 117_000_000, ['Crowd two']],
    ['w33:t1', 116_000_000, ['Crowd three']],
];

export function crowdFixture(store: Store): void {
    pairFixture(store);
    for (const [tab, cursor, names] of CROWD) {
        const tasks = names.map((name, n) => ({ key: `${tab}-${n}`, name, ops: [add('now', `${name} now`)] }));
        step(store, { tab, at: BASE_AT - 1_000_000, lanes: [{ pane: tab.replace(':t1', ':p1'), source: sourceOf('-home-u-shop'), cursor }], tasks });
        claim(store, tab, 'terminal');
    }
}

export const MIRROR_VIEW ={ tab: 'w9:t1', pane: 'w9:p1' } as const;
export const MIRROR_ORIGIN = { tab: DESKTOP_ONE, pane: 't19' } as const;
export const MIRROR_FACTS: readonly (readonly [Section, number])[] = [['goal', 1], ['now', 1], ['needs', 1], ['decisions', 1], ['next', 2]];

export function mirroredPair(store: Store): void {
    const source = sourceOf('-home-u-shop');
    step(store, { tab: MIRROR_ORIGIN.tab, at: BASE_AT - 7_200_000, lanes: [{ pane: MIRROR_ORIGIN.pane, source, cursor: 115_232_007 }], tasks: [{ key: 'desk', name: 'Desktop review', ops: manyOps('desktop', MIRROR_FACTS) }] });
    claim(store, MIRROR_ORIGIN.tab, 'desktop');
    follow(store, MIRROR_VIEW.tab, BASE_AT - 600_000, [{ pane: MIRROR_VIEW.pane, source, cursor: 116_000_000 }]);
    claim(store, MIRROR_VIEW.tab, 'terminal');
    viewTab(store, MIRROR_VIEW.tab, MIRROR_VIEW.pane);
}

export function splitFixture(store: Store): void {
    const source = sourceOf('-home-u-split');
    follow(store, SPLIT_DESKTOP, BASE_AT - 9_000_000, [{ pane: 't19', source, cursor: 28_000_000 }]);
    step(store, { tab: SPLIT_DESKTOP, at: BASE_AT - 8_000_000, lanes: [{ pane: 't19', source, cursor: 84_300_000 }], tasks: [{ key: 'desk', name: 'Desk task', ops: [add('now', 'desk now')] }] });
    follow(store, 'w29:t1', BASE_AT - 7_000_000, [{ pane: 'w29:p1', source, cursor: 51_500_000 }]);
    step(store, { tab: 'w29:t1', at: BASE_AT - 6_000_000, lanes: [{ pane: 'w29:p1', source, cursor: 106_700_000 }], tasks: [{ key: 'old', name: 'Older reader', ops: [add('needs', 'older reader need')] }] });
    follow(store, 'w2A:t1', BASE_AT - 5_000_000, [{ pane: 'w2A:p1', source, cursor: 107_000_000 }]);
    step(store, { tab: 'w2A:t1', at: BASE_AT - 4_000_000, lanes: [{ pane: 'w2A:p1', source, cursor: 116_900_000 }], tasks: [{ key: 'new', name: 'Newest reader', ops: [add('next', 'newest reader next')] }] });
    step(store, { tab: 'w2C:t1', at: BASE_AT - 3_000_000, lanes: [{ pane: 'w2C:p1', source, cursor: 110_000_000 }] });
    for (const tab of ['w29:t1', 'w2A:t1', 'w2C:t1']) {
        claim(store, tab, 'terminal');
    }
    claim(store, SPLIT_DESKTOP, 'desktop');
}

export const MIXED = { tab: 'w5:t1', a: 'w5:p1', b: 'w5:p2', view: 'w6:t1', viewPane: 'w6:p1' } as const;

export function mixedFixture(store: Store): void {
    const [a, b] = [sourceOf('-home-u-mix'), sourceOf('-home-u-mix', OTHER_SESSION)];
    const panes = [MIXED.a, MIXED.b];
    step(store, { tab: MIXED.tab, at: BASE_AT - 7_000_000, lanes: [{ pane: MIXED.a, source: a, cursor: 100 }, { pane: MIXED.b, source: b, cursor: 100 }], tasks: [{ key: 'both', name: 'Two sessions', panes, ops: [add('needs', 'born from both sessions')] }] });
    step(store, { tab: MIXED.tab, at: BASE_AT - 6_000_000, lanes: [{ pane: MIXED.b, source: b, cursor: 200 }], tasks: [{ key: 'both', name: 'Two sessions', panes, ops: [add('needs', 'born from session B only')] }] });
    follow(store, MIXED.view, BASE_AT - 5_000_000, [{ pane: MIXED.viewPane, source: a, cursor: 150 }]);
    claim(store, MIXED.tab, 'terminal');
    claim(store, MIXED.view, 'terminal');
}

export interface GuiRig {
    readonly dir: string;
    readonly publisher: GuiPublisher;
    readonly logged: string[];
    fileOf(tab: string): string;
}

export function guiRig(world: SharedWorld, extra: Partial<GuiPublisherDeps> = {}): GuiRig {
    const dir = join(world.dir, 'gui');
    mkdirSync(dir, { recursive: true });
    const logged: string[] = [];
    const now = (): Instant => instant(world.clock.at);
    const reads = new DesktopReads({ store: world.store, dir: must(parseDirectory(dir)), now, republish: (): void => undefined, mode: 'daemon' });
    const steady = (tab: ScopeId, view: TabViewRecord | null): GuiReads => ({ ...reads.read(tab, view), plugin: null, zone: textOf('UTC'), locale: 'en' });
    const publisher = new GuiPublisher({ dir: must(parseDirectory(dir)), records: world.store.records, views: world.store.views, now, log: (line): void => { logged.push(line); }, reads: steady, ...extra });
    return { dir, publisher, logged, fileOf: (tab: string): string => readFileSync(join(dir, `${encodeURIComponent(tab)}.json`), 'utf8') };
}

export function spoilOpenFacts(store: Store, tab: string): void {
    store.db.exec('PRAGMA ignore_check_constraints = ON');
    store.db.prepare("UPDATE fact SET section = 'bogus' WHERE tab_id = ? AND state = 'open'").run(tab);
    store.db.exec('PRAGMA ignore_check_constraints = OFF');
}

export function withShareSetting<T>(setting: string, read: () => T): T {
    const was = process.env['TAB_RECAP_SESSION_SHARE'];
    process.env['TAB_RECAP_SESSION_SHARE'] = setting;
    try {
        return read();
    } finally {
        if (was === undefined) {
            delete process.env['TAB_RECAP_SESSION_SHARE'];
        } else {
            process.env['TAB_RECAP_SESSION_SHARE'] = was;
        }
    }
}
