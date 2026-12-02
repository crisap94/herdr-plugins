import { test } from 'node:test';
import { withScopesSetting } from './scopes-setting.ts';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { instant, must, parseDirectory, type Instant } from '@stateforge-labs/session-ledger';
import { GuiPublisher } from '#src/adapters/desktop/publisher.ts';
import { matches } from '#test/e2e/support/replay-world.ts';
import { tabId } from '#test/support/ids.ts';
import { dumpOf } from './store-dump.ts';
import { DESKTOP_LANE, TERMINAL_LANE, desktopFixture, promptOf, storeAt, terminalFixture } from './prompt-world.ts';
import { scopeWorld, turnScript, type ScopeWorld } from './scope-world.ts';
import { scratchDir } from '#test/db/support.ts';
import { rmSync } from 'node:fs';
import { brand, textOf, type Clock, type Curating, type LegacyWriter as Writer, type Written } from '@stateforge-labs/session-ledger';
import { wireEngine } from '#src/daemon/engine-wire.ts';
import { EventStream } from '#src/recap/application/lane-events.ts';
import { emptyBoard } from '#src/recap/domain/board.ts';
import { laneFrom } from '#src/recap/domain/lane.ts';
import { memoryStore } from '#test/db/support.ts';
import { registryWith } from '#test/fakes/transcript-registry.ts';
import { seenLane } from '#test/support/seen.ts';
import { NO_REPOS } from '#test/support.ts';

const steadyOf = (text: string): string => {
    const seen = new Map<string, string>();
    return text.replace(/fct_[0-9a-z]+/g, (id) => {
        const known = seen.get(id) ?? `fct_${seen.size}`;
        seen.set(id, known);
        return known;
    });
};

const SCOPE_TABLES = new Set(['adopted_fact', 'origin_shadow', 'scope_lane', 'session_origin', 'session_scope']);

const rowsOf = (world: ScopeWorld): string => {
    const dump = dumpOf(world.path);
    assert.deepEqual([...SCOPE_TABLES].flatMap((name) => dump.tables[name] ?? []), [], 'off writes no session scope row');
    const tables = Object.fromEntries(Object.entries(dump.tables).filter(([name]) => !SCOPE_TABLES.has(name)).map(([name, rows]) => [name, rows.map((row) => row.replace(/x'[0-9a-f]+'/g, "x'id'").replace(/fct_[0-9a-z]+/g, 'fct_id').replaceAll(world.dir, '<dir>')).toSorted()]));
    return `${JSON.stringify({ version: dump.version, tables }, null, 1)}\n`;
};

const documentOf = (world: ScopeWorld): string => {
    const publisher = new GuiPublisher({ dir: must(parseDirectory(join(world.dir, 'gui'))), records: world.store.records, views: world.store.views, now: (): Instant => instant(world.clock.at), log: (): void => undefined });
    return `${steadyOf(JSON.stringify(publisher.document(tabId(DESKTOP_LANE.tab)), null, 1))}\n`;
};

test('off keeps today\'s rows', async () => {
    const world = scopeWorld({ name: 'scope-off-rows' });
    try {
        await turnScript(world);
        assert.equal(world.calls.length, 3);
        matches('unify-scopes-off-rows.json', rowsOf(world));
    } finally {
        world.done();
    }
});

test('off keeps today\'s prompts and documents', async () => {
    const world = scopeWorld({ name: 'scope-off-gui' });
    const dir = scratchDir('scope-off-prompts');
    try {
        await turnScript(world);
        assert.equal(world.store.scopes.active(), 'inert');
        assert.deepEqual([TERMINAL_LANE, DESKTOP_LANE].flatMap((lane) => world.store.scopes.scopesOf(tabId(lane.tab))), []);
        assert.deepEqual(world.asked, [TERMINAL_LANE.tab, DESKTOP_LANE.tab, TERMINAL_LANE.tab]);
        matches('unify-scopes-off-gui.json', documentOf(world));
        const terminal = storeAt(join(dir, 'terminal.db'));
        terminalFixture(terminal);
        matches('unify-terminal-prompt.txt', await promptOf(terminal, TERMINAL_LANE, 'sess-1'));
        terminal.close();
        const desktop = storeAt(join(dir, 'desktop.db'));
        desktopFixture(desktop);
        matches('unify-desktop-prompt.txt', await promptOf(desktop, DESKTOP_LANE, 'sess-1'));
        desktop.close();
    } finally {
        world.done();
        rmSync(dir, { recursive: true, force: true });
    }
});

test('off wires today\'s engine: the book stays inert and nothing is said about scopes', () => {
    const store = memoryStore();
    const logs: string[] = [];
    try {
        const summarizer: Writer = { backend: textOf('fake'), contract: 'strict', write: (): Promise<Written> => Promise.resolve({ kind: 'written', text: textOf(JSON.stringify({ ops: [] })), costUsd: brand<number, 'Usd'>(0) }) };
        const clock: Clock = { now: (): Instant => instant(1_000) };
        const curation: Curating = { request: (): Promise<void> => Promise.resolve(), afterRun: (): Promise<void> => Promise.resolve() };
        const events = new EventStream({ tokens: { report: (): Promise<{ readonly kind: 'done' }> => Promise.resolve({ kind: 'done' }) }, workspaces: { reportWorkspace: (): Promise<{ readonly kind: 'done' }> => Promise.resolve({ kind: 'done' }), workspaces: (): Promise<{ readonly kind: 'workspaces'; readonly ids: readonly never[] }> => Promise.resolve({ kind: 'workspaces', ids: [] }) }, enabled: (): 'absent' => 'absent', startedAt: instant(1), log: (): void => undefined });
        const { recaps } = withScopesSetting('off', () => wireEngine({ store, backends: { summarizer: (): Writer => summarizer, enumerator: (): null => null }, transcripts: registryWith({}), clock, repos: NO_REPOS, curation, events, board: emptyBoard, ledger: (): void => undefined, log: (line): void => { logs.push(line); } }));
        recaps.sync(tabId(TERMINAL_LANE.tab), [laneFrom(seenLane({ paneId: TERMINAL_LANE.pane, tabId: TERMINAL_LANE.tab, workspaceId: 'w1', agent: 'claude', session: 'a1005eba-1111-2222-3333-444455556666' }))]);
        assert.equal(store.scopes.active(), 'inert');
        assert.deepEqual(store.scopes.scopesOf(tabId(TERMINAL_LANE.tab)), []);
        assert.deepEqual(logs.filter((line) => line.includes('session scopes')), []);
    } finally {
        store.close();
    }
});
