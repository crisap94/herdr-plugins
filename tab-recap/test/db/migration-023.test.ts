import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { MIGRATIONS } from '#src/adapters/db/schema/index.ts';
import { claimAsTerminal, storeAt, terminalFixture, TERMINAL_LANE } from '#test/unify/prompt-world.ts';
import { dumpOf, sameRows } from '#test/unify/store-dump.ts';
import { scratchDir } from './support.ts';

const NEW_TABLES = ['adopted_fact', 'origin_shadow', 'scope_lane', 'session_origin', 'session_scope'];

test('migrating to 23 keeps every row and adds the five session scope tables, empty', () => {
    const dir = scratchDir('migration-023');
    try {
        const file = join(dir, 'tab-recap.db');
        const old = storeAt(file, MIGRATIONS.slice(0, 22));
        terminalFixture(old);
        claimAsTerminal(old, TERMINAL_LANE.tab);
        old.close();
        const before = dumpOf(file);
        assert.equal(before.version, 22);
        storeAt(file, MIGRATIONS.slice(0, 23)).close();
        const after = dumpOf(file);
        assert.equal(after.version, 23);
        assert.deepEqual(sameRows(before, after, Object.keys(before.tables)), []);
        assert.deepEqual(Object.keys(after.tables).filter((name) => !(name in before.tables)).toSorted(), NEW_TABLES);
        assert.deepEqual(NEW_TABLES.flatMap((name) => after.tables[name] ?? []), []);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
