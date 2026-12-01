import { test } from 'node:test';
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

const steadyOf = (text: string): string => {
    const seen = new Map<string, string>();
    return text.replace(/fct_[0-9a-z]+/g, (id) => {
        const known = seen.get(id) ?? `fct_${seen.size}`;
        seen.set(id, known);
        return known;
    });
};

const rowsOf = (world: ScopeWorld): string => {
    const dump = dumpOf(world.path);
    const tables = Object.fromEntries(Object.entries(dump.tables).map(([name, rows]) => [name, rows.map((row) => row.replace(/x'[0-9a-f]+'/g, "x'id'").replace(/fct_[0-9a-z]+/g, 'fct_id').replaceAll(world.dir, '<dir>')).toSorted()]));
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
