import { test } from 'node:test';
import { withScopesSetting } from './scopes-setting.ts';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { brand, instant, must, parseDirectory, textOf, type Clock, type Curating, type Instant, type LegacyWriter as Writer, type Written } from '@stateforge-labs/session-ledger';
import type { Store } from '#src/adapters/db/database.ts';
import { GuiPublisher } from '#src/adapters/desktop/publisher.ts';
import { wireEngine } from '#src/daemon/engine-wire.ts';
import { messagesFor } from '#src/i18n/index.ts';
import type { SessionShare } from '#src/ports/session-history.ts';
import { EventStream } from '#src/recap/application/lane-events.ts';
import { emptyBoard } from '#src/recap/domain/board.ts';
import { scratchDir } from '#test/db/support.ts';
import { matches } from '#test/e2e/support/replay-world.ts';
import { registryWith } from '#test/fakes/transcript-registry.ts';
import { tabId } from '#test/support/ids.ts';
import { NO_REPOS } from '#test/support.ts';
import { GOLDEN_A, goldenStore, laneOn, nextPrompt, originTab, sourceOfSession } from './adopt-golden-world.ts';
import { countIn } from './adoption-world.ts';
import { DESKTOP_LANE, DESKTOP_SOURCE, TERMINAL_LANE, TERMINAL_SOURCE, desktopFixture, promptOf, storeAt, terminalFixture, type Lane } from './prompt-world.ts';

const sessionOf = (source: string): string => source.slice(source.lastIndexOf('/') + 1).replace('.jsonl', '');

function withScopeRows(path: string, fixture: (store: Store) => void, lane: Lane, source: string): void {
    const store = goldenStore(path);
    fixture(store);
    store.scopes.enable();
    store.scopes.attach(tabId(lane.tab), [laneOn(lane, sessionOf(source))]);
    for (const table of ['session_scope', 'scope_lane', 'adopted_fact', 'session_origin']) {
        assert.ok(countIn(store, `SELECT count(*) AS n FROM ${table}`) > 0, `the v23 store holds ${table} rows`);
    }
    store.close();
}

function wiredOff(store: Store): void {
    const summarizer: Writer = { backend: textOf('fake'), contract: 'strict', write: (): Promise<Written> => Promise.resolve({ kind: 'written', text: textOf(JSON.stringify({ ops: [] })), costUsd: brand<number, 'Usd'>(0) }) };
    const clock: Clock = { now: (): Instant => instant(1_000) };
    const curation: Curating = { request: (): Promise<void> => Promise.resolve(), afterRun: (): Promise<void> => Promise.resolve() };
    const events = new EventStream({ tokens: { report: (): Promise<{ readonly kind: 'done' }> => Promise.resolve({ kind: 'done' }) }, workspaces: { reportWorkspace: (): Promise<{ readonly kind: 'done' }> => Promise.resolve({ kind: 'done' }), workspaces: (): Promise<{ readonly kind: 'workspaces'; readonly ids: readonly never[] }> => Promise.resolve({ kind: 'workspaces', ids: [] }) }, enabled: (): 'absent' => 'absent', startedAt: instant(1), log: (): void => undefined });
    withScopesSetting('off', () => wireEngine({ store, backends: { summarizer: (): Writer => summarizer, enumerator: (): null => null }, transcripts: registryWith({}), clock, repos: NO_REPOS, curation, events, board: emptyBoard, ledger: (): void => undefined, log: (): void => undefined }));
}

function documentOf(store: Store, dir: string): string {
    const publisher = new GuiPublisher({ dir: must(parseDirectory(join(dir, 'gui'))), records: store.records, views: store.views, now: (): Instant => instant(Date.parse('2026-11-01T10:00:00Z')), log: (): void => undefined, shared: store.sessionHistory, messages: messagesFor('en'), share: (): SessionShare => 'on' });
    return JSON.stringify(publisher.document(tabId(DESKTOP_LANE.tab)));
}

test('scope rows with the setting off give main\'s prompts and rows', async () => {
    const dir = scratchDir('scope-off-v23');
    try {
        withScopeRows(join(dir, 'terminal.db'), terminalFixture, TERMINAL_LANE, TERMINAL_SOURCE);
        withScopeRows(join(dir, 'desktop.db'), desktopFixture, DESKTOP_LANE, DESKTOP_SOURCE);
        const plain = storeAt(join(dir, 'plain.db'));
        desktopFixture(plain);
        const legacy = documentOf(plain, dir);
        plain.close();
        const terminal = storeAt(join(dir, 'terminal.db'));
        wiredOff(terminal);
        assert.equal(terminal.scopes.active(), 'inert');
        assert.deepEqual(terminal.scopes.scopesOf(tabId(TERMINAL_LANE.tab)), []);
        matches('unify-terminal-prompt.txt', await promptOf(terminal, TERMINAL_LANE, 'sess-1'));
        terminal.close();
        const desktop = storeAt(join(dir, 'desktop.db'));
        wiredOff(desktop);
        assert.equal(desktop.scopes.active(), 'inert');
        assert.equal(documentOf(desktop, dir), legacy, 'the GUI document is the legacy-only one');
        matches('unify-desktop-prompt.txt', await promptOf(desktop, DESKTOP_LANE, 'sess-1'));
        desktop.close();
        withScopeRows(join(dir, 'origin.db'), originTab, TERMINAL_LANE, sourceOfSession(GOLDEN_A));
        const origin = goldenStore(join(dir, 'origin.db'));
        wiredOff(origin);
        matches('unify-adopt-origin-prompt.txt', await nextPrompt(origin, TERMINAL_LANE.tab, laneOn(TERMINAL_LANE, GOLDEN_A), sourceOfSession(GOLDEN_A)));
        origin.close();
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
