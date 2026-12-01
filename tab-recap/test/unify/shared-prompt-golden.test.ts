import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Store } from '#src/adapters/db/database.ts';
import { matches } from '#test/e2e/support/replay-world.ts';
import { scratchDir } from '#test/db/support.ts';
import { paneId, tabId } from '#test/support/ids.ts';
import { DESKTOP_LANE, DESKTOP_SOURCE, TERMINAL_LANE, TERMINAL_SOURCE, desktopFixture, promptOf, storeAt, terminalFixture, type Lane } from './prompt-world.ts';
import { BASE_AT, claim, manyOps, step } from './shared-world.ts';

const DESKTOP_THREE = 'tb00000000000000000000000000000003';

function sharedStore(dir: string, fill: (store: Store) => void, origin: Lane, source: string, host: 'terminal' | 'desktop'): Store {
    const store = storeAt(join(dir, `${host}-origin.db`));
    fill(store);
    step(store, { tab: origin.tab, at: BASE_AT - 7_200_000, lanes: [{ pane: origin.pane, source, cursor: 9_000 }], tasks: [{ key: 'login', name: 'Origin work', ops: manyOps('origin') }] });
    claim(store, origin.tab, host);
    return store;
}

async function promptWithOrigin(fill: (store: Store) => void, view: Lane, origin: Lane, source: string, host: 'terminal' | 'desktop'): Promise<string> {
    const dir = scratchDir('shared-prompt');
    const store = sharedStore(dir, fill, origin, source, host);
    try {
        const shared = store.sessionHistory.sharedFor(tabId(view.tab), [paneId(view.pane)]);
        assert.deepEqual(shared.flatMap((lane) => lane.origins.map((each) => each.tab)), [origin.tab], 'the view has the origin\'s session in its shared history');
        return await promptOf(store, view, 'sess-1');
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
}

test('the writer prompt never carries a shared task, for a desktop view with a terminal origin', async () => {
    const prompt = await promptWithOrigin(desktopFixture, DESKTOP_LANE, { tab: 'w2Q:t1', pane: 'w2Q:p1', workspace: 'w2Q' }, DESKTOP_SOURCE, 'terminal');
    assert.ok(!prompt.includes('· from '));
    matches('unify-desktop-prompt.txt', prompt);
});

test('and for a terminal view with a desktop origin', async () => {
    const prompt = await promptWithOrigin(terminalFixture, TERMINAL_LANE, { tab: DESKTOP_THREE, pane: 't7', workspace: 'desk' }, TERMINAL_SOURCE, 'desktop');
    assert.ok(!prompt.includes('· from '));
    matches('unify-terminal-prompt.txt', prompt);
});
