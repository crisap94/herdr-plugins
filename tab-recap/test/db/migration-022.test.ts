import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { MIGRATIONS } from '#src/adapters/db/schema/index.ts';
import { claimAsTerminal, storeAt, terminalFixture, TERMINAL_LANE } from '#test/unify/prompt-world.ts';
import { dumpOf, sameRows } from '#test/unify/store-dump.ts';
import { scratchDir } from './support.ts';

test('migrating keeps every row and adds an empty merged_store', () => {
    const dir = scratchDir('migration-022');
    try {
        const file = join(dir, 'tab-recap.db');
        const old = storeAt(file, MIGRATIONS.slice(0, 21));
        terminalFixture(old);
        claimAsTerminal(old, TERMINAL_LANE.tab);
        old.close();
        const before = dumpOf(file);
        assert.equal(before.version, 21);
        assert.equal(Object.keys(before.tables).length, 31);
        assert.ok(Object.values(before.tables).filter((rows) => rows.length > 0).length >= 15, 'the v21 fixture fills most tables');
        storeAt(file, MIGRATIONS.slice(0, 22)).close();
        const after = dumpOf(file);
        assert.equal(after.version, 22);
        assert.deepEqual(sameRows(before, after, Object.keys(before.tables)), []);
        assert.deepEqual(after.tables['merged_store'], []);
        assert.deepEqual(Object.keys(after.tables).filter((name) => !(name in before.tables)), ['merged_store']);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
