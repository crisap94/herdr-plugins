import { test } from 'node:test';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { scratchDir } from '#test/db/support.ts';
import { matches } from '#test/e2e/support/replay-world.ts';
import { TERMINAL_LANE } from './prompt-world.ts';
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
