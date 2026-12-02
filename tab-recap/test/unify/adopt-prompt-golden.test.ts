import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { scratchDir } from '#test/db/support.ts';
import { matches } from '#test/e2e/support/replay-world.ts';
import type { Store } from '#src/adapters/db/database.ts';
import { DisplayedWriter } from '#src/adapters/job/scope-display.ts';
import { tabId } from '#test/support/ids.ts';
import { TERMINAL_LANE, type Lane } from './prompt-world.ts';
import { GOLDEN_A, GOLDEN_B, goldenStore, laneOn, nextPrompt, originTab, sourceOfSession, switchedTab } from './adopt-golden-world.ts';

async function inStore<T>(name: string, work: (path: string) => Promise<T>): Promise<T> {
    const dir = scratchDir(name);
    try {
        return await work(join(dir, 'tab-recap.db'));
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

test('the origin tab\'s next prompt, today', async () => {
    await inStore('adopt-golden-today', async (path) => {
        const store = goldenStore(path);
        originTab(store);
        matches('unify-adopt-origin-prompt.txt', await nextPrompt(store, TERMINAL_LANE.tab, laneOn(TERMINAL_LANE, GOLDEN_A), sourceOfSession(GOLDEN_A)));
        store.close();
    });
});

test('a switched tab\'s next prompt, today', async () => {
    await inStore('switch-golden-today', async (path) => {
        const store = goldenStore(path);
        switchedTab(store);
        matches('unify-switched-carry-prompt.txt', await nextPrompt(store, TERMINAL_LANE.tab, laneOn(TERMINAL_LANE, GOLDEN_B), sourceOfSession(GOLDEN_B)));
        store.close();
    });
});

const scopeLane = (session: string): Lane => ({ tab: `ss:claude:${session}`, pane: session, workspace: 'w1' });

const scopePrompt = (store: Store, session: string): Promise<string> =>
    nextPrompt(store, scopeLane(session).tab, laneOn(scopeLane(session), session), sourceOfSession(session), (inner) => new DisplayedWriter(inner, store.scopes));

test('the first scope prompt equals the origin\'s next prompt', async () => {
    await inStore('adopt-golden-on', async (path) => {
        const store = goldenStore(path);
        originTab(store);
        store.scopes.enable();
        store.scopes.attach(tabId(TERMINAL_LANE.tab), [laneOn(TERMINAL_LANE, GOLDEN_A)]);
        matches('unify-adopt-origin-prompt.txt', await scopePrompt(store, GOLDEN_A));
        store.close();
    });
});

test('a switched tab\'s prompt is unchanged with scopes on', async () => {
    await inStore('switch-golden-on', async (path) => {
        const store = goldenStore(path);
        switchedTab(store);
        store.scopes.enable();
        store.scopes.attach(tabId(TERMINAL_LANE.tab), [laneOn(TERMINAL_LANE, GOLDEN_A)]);
        store.scopes.attach(tabId(TERMINAL_LANE.tab), [laneOn(TERMINAL_LANE, GOLDEN_B)]);
        const kinds = store.db.prepare(`SELECT kind FROM session_origin WHERE scope_id = 'ss:claude:${GOLDEN_B}'`).all().map((row) => row['kind']);
        assert.ok(kinds.length > 0 && kinds.every((kind) => kind === 'carry'), 'the switched scope carries the old one');
        matches('unify-switched-carry-prompt.txt', await scopePrompt(store, GOLDEN_B));
        store.close();
    });
});
