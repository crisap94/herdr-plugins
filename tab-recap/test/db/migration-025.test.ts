import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { instant, must } from '@stateforge-labs/session-ledger';
import { MIGRATIONS } from '#src/adapters/db/schema/index.ts';
import { parseSessionId } from '#src/recap/domain/ids.ts';
import { claimAsTerminal, storeAt, terminalFixture, TERMINAL_LANE } from '#test/unify/prompt-world.ts';
import { dumpOf, sameRows } from '#test/unify/store-dump.ts';
import { scratchDir } from './support.ts';

test('migrating to 25 keeps every row and adds the feed cursor table, empty', () => {
    const dir = scratchDir('migration-025');
    try {
        const file = join(dir, 'tab-recap.db');
        const old = storeAt(file, MIGRATIONS.slice(0, 24));
        terminalFixture(old);
        claimAsTerminal(old, TERMINAL_LANE.tab);
        old.close();
        const before = dumpOf(file);
        assert.equal(before.version, 24);
        storeAt(file, MIGRATIONS.slice(0, 25)).close();
        const after = dumpOf(file);
        assert.equal(after.version, 25);
        assert.deepEqual(sameRows(before, after, Object.keys(before.tables)), []);
        assert.deepEqual(Object.keys(after.tables).filter((name) => !(name in before.tables)), ['feed_cursor']);
        assert.deepEqual(after.tables['feed_cursor'], []);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('a cursor is written, read back, replaced and forgotten', () => {
    const dir = scratchDir('feed-cursor');
    try {
        const store = storeAt(join(dir, 'tab-recap.db'));
        const session = must(parseSessionId('s-1'));
        assert.equal(store.feedCursors.read(session), null);
        store.feedCursors.write(session, { since: instant(100), restore: 'pending' }, instant(100));
        assert.deepEqual(store.feedCursors.read(session), { since: instant(100), restore: 'pending' });
        store.feedCursors.write(session, { since: instant(200), restore: 'done' }, instant(200));
        assert.deepEqual(store.feedCursors.read(session), { since: instant(200), restore: 'done' });
        store.feedCursors.forgetBefore(instant(150));
        assert.deepEqual(store.feedCursors.read(session), { since: instant(200), restore: 'done' });
        store.feedCursors.forgetBefore(instant(250));
        assert.equal(store.feedCursors.read(session), null);
        store.close();
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
