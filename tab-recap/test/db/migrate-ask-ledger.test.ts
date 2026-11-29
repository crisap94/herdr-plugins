import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { IN_MEMORY } from '@stateforge-labs/session-ledger-sqlite/unstable/connection.ts';
import { storeOver } from '#src/adapters/db/database.ts';
import { versionOf } from '@stateforge-labs/session-ledger-sqlite/unstable/migrate.ts';
import { openDatabase } from '#src/adapters/db/open.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { MIGRATIONS } from '#src/adapters/db/schema/index.ts';
import { toolName } from '@stateforge-labs/herdr-sdk/pane-tokens';
import { must } from '@stateforge-labs/session-ledger';
import { COMPACT_EXCHANGE } from '#src/recap/domain/compact-request.ts';
import { scratchDir, shapeOf } from './support.ts';
import { rid } from '../fakes/ask-ledger.ts';

test('migration 15 from a v14 database: every compact_ask row is a settled compact ask, none is unfinished; upgraded == fresh', () => {
    const dir = scratchDir('v14');
    try {
        const path = join(dir, 'tab-recap.db');
        const old = openDatabase(fsPathOf(path), MIGRATIONS.slice(0, 14));
        assert.equal(old.kind, 'ready');
        old.db.exec("INSERT INTO compact_ask (tool, id, pane, at) VALUES ('coordinator', 'r7', 'w1:p1', 5), ('reviewer', 'r8', 'w1:p2', 6)");
        old.db.close();
        const opened = openDatabase(fsPathOf(path));
        assert.equal(opened.kind, 'ready');
        const { db } = opened;
        assert.equal(versionOf(db), MIGRATIONS.length);
        assert.deepEqual(db.prepare('SELECT exchange, requester, id, pane, at, ref, outcome FROM ask ORDER BY id').all().map((row) => [row['exchange'], row['requester'], row['id'], row['pane'], row['at'], row['ref'], row['outcome']]), [
            ['compact', 'coordinator', 'r7', 'w1:p1', 5, null, 'settled'],
            ['compact', 'reviewer', 'r8', 'w1:p2', 6, null, 'settled'],
        ]);
        assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'compact_ask'").get(), null, 'compact_ask is gone');
        const store = storeOver(db);
        assert.deepEqual(store.asks.unfinished(), [], 'no copied row is interrupted');
        assert.equal(store.asks.seen(COMPACT_EXCHANGE, must(toolName('coordinator')), rid('r7')), 'seen', 'a seen id stays seen');
        assert.deepEqual(shapeOf(db), shapeOf(openDatabase(fsPathOf(IN_MEMORY)).db), 'upgraded == fresh');
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
        db.close();
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
