import { test } from 'node:test';
import { copyFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { matches } from '#test/e2e/support/replay-world.ts';
import { scratchDir } from '#test/db/support.ts';
import { DESKTOP_LANE, TERMINAL_LANE, desktopFixture, promptOf, storeAt, terminalFixture, type Lane } from './prompt-world.ts';

async function promptFromCopy(file: string, lane: Lane, dir: string): Promise<string> {
    const copy = join(dir, `copy-${lane.pane.replaceAll('/', '-')}.db`);
    copyFileSync(file, copy);
    const store = storeAt(copy);
    try {
        return await promptOf(store, lane, 'sess-1');
    } finally {
        store.close();
    }
}

function fixtureFile(dir: string, name: string, fill: typeof desktopFixture): string {
    const file = join(dir, name);
    const store = storeAt(file);
    fill(store);
    store.close();
    return file;
}

test('a desktop tab\'s prompt is the same from its own store and from the merged store', async () => {
    const dir = scratchDir('merge-prompt');
    try {
        const desktop = fixtureFile(dir, 'desktop.db', desktopFixture);
        matches('unify-desktop-prompt.txt', await promptFromCopy(desktop, DESKTOP_LANE, dir));
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('and a terminal tab\'s prompt is unchanged by the merge', async () => {
    const dir = scratchDir('merge-prompt');
    try {
        const terminal = fixtureFile(dir, 'terminal.db', terminalFixture);
        matches('unify-terminal-prompt.txt', await promptFromCopy(terminal, TERMINAL_LANE, dir));
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
