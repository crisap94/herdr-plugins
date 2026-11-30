import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { instant, textOf, usdOf } from '@stateforge-labs/session-ledger';
import { latestVersion } from '@stateforge-labs/session-ledger-sqlite/unstable/migrate.ts';
import { storeOver } from '#src/adapters/db/database.ts';
import { openDatabase } from '#src/adapters/db/open.ts';
import { MIGRATIONS } from '#src/adapters/db/schema/index.ts';
import { closeDatabase } from '@stateforge-labs/session-ledger-sqlite/unstable/connection.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { paneIdOf } from '#src/recap/domain/ids.ts';
import { cursor, recordOps } from '#test/db/support.ts';
import { tabId } from '#test/support/ids.ts';
import { viewRecord } from '#test/support/tab-view-records.ts';
import { dumpOf, sameRows } from '#test/unify/store-dump.ts';

function v20Store(root: string): string {
    const path = join(root, 'tab-recap.db');
    const opened = openDatabase(fsPathOf(path), MIGRATIONS.slice(0, 20));
    assert.equal(opened.kind, 'ready');
    const store = storeOver(opened.db);
    recordOps(store, { scope: tabId('w1:t1'), at: instant(1000), cause: 'requested', backend: textOf('fake'), language: textOf('en'), costUsd: usdOf(0), error: null, sessions: [cursor('w1:p1')], tasks: [{ id: textOf('t1'), name: textOf('Login'), sessions: [paneIdOf('w1:p1')] }], ops: [] });
    store.views.writeTab(viewRecord({ tab: 'w1:t1', column: 'w1:p9', at: 1000, lanes: [{ pane: 'w1:p1', agent: 'claude', status: 'idle', title: 'login', cwd: '/repo' }] }));
    store.views.writeTab(viewRecord({ tab: 'tb00000000000000000000000001', column: null, at: 2000, lanes: [{ pane: 't19', agent: 'claude', status: 'working', title: 'desk', cwd: '/desk' }] }));
    store.close();
    return path;
}

const tabHostRows = (path: string): readonly string[] => dumpOf(path).tables['tab_host'] ?? [];

test('migrating a v20 store adds tab_host and keeps every row', () => {
    const root = mkdtempSync(join(tmpdir(), 'migration-021-'));
    try {
        const path = v20Store(root);
        const before = dumpOf(path);
        assert.equal(before.version, 20);
        assert.equal(Object.keys(before.tables).length, 30);
        assert.ok((before.tables['tab'] ?? []).length === 2 && (before.tables['lane'] ?? []).length === 2 && (before.tables['run'] ?? []).length > 0);
        const opened = openDatabase(fsPathOf(path), MIGRATIONS.slice(0, 21));
        assert.equal(opened.kind, 'ready');
        closeDatabase(opened.db);
        const after = dumpOf(path);
        assert.deepEqual(sameRows(before, after, Object.keys(before.tables)), []);
        assert.ok('tab_host' in after.tables);
        assert.deepEqual(tabHostRows(path), []);
        assert.equal(after.version, 21);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('a v20 store opened with every migration reaches the latest version and tab_host is still empty', () => {
    const root = mkdtempSync(join(tmpdir(), 'migration-021-'));
    try {
        const path = v20Store(root);
        const before = dumpOf(path);
        const opened = openDatabase(fsPathOf(path), MIGRATIONS);
        assert.equal(opened.kind, 'ready');
        closeDatabase(opened.db);
        const after = dumpOf(path);
        assert.equal(after.version, latestVersion(MIGRATIONS));
        assert.deepEqual(tabHostRows(path), []);
        assert.deepEqual(sameRows(before, after, Object.keys(before.tables)), []);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
