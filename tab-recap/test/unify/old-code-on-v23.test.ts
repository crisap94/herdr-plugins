import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { storeOver } from '#src/adapters/db/database.ts';
import { openDatabase, openForRole } from '#src/adapters/db/open.ts';
import { MIGRATIONS } from '#src/adapters/db/schema/index.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { scratchDir } from '#test/db/support.ts';
import { tabId } from '#test/support/ids.ts';
import { laneOn } from './adopt-golden-world.ts';
import { TERMINAL_LANE, desktopFixture, storeAt, terminalFixture } from './prompt-world.ts';
import { dumpOf } from './store-dump.ts';

const OLD = MIGRATIONS.slice(0, 22);

interface Seen {
    readonly sha256: string;
    readonly size: number;
    readonly mtime: number;
}

const seenOf = (path: string): Seen => {
    const stat = statSync(path);
    return { sha256: createHash('sha256').update(readFileSync(path)).digest('hex'), size: stat.size, mtime: stat.mtimeMs };
};

test('old code opening a v23 store with adopted rows leaves it unchanged', () => {
    const dir = scratchDir('old-code-on-v23');
    const spare = scratchDir('old-code-on-v23-dumps');
    try {
        const file = join(dir, 'tab-recap.db');
        const store = storeAt(file, MIGRATIONS.slice(0, 23));
        terminalFixture(store);
        desktopFixture(store);
        store.scopes.enable();
        store.scopes.attach(tabId(TERMINAL_LANE.tab), [laneOn(TERMINAL_LANE, '7c35eba4-1111-2222-3333-444455556666')]);
        store.close();
        assert.equal(statSync(`${file}-wal`, { throwIfNoEntry: false })?.size ?? 0, 0);
        rmSync(`${file}-wal`, { force: true });
        rmSync(`${file}-shm`, { force: true });
        assert.deepEqual(readdirSync(dir), ['tab-recap.db']);
        const before = seenOf(file);
        copyFileSync(file, join(spare, 'before.db'));
        const dumped = dumpOf(join(spare, 'before.db'));
        assert.equal(dumped.version, 23);
        assert.ok((dumped.tables['adopted_fact'] ?? []).length > 0, 'the v23 store holds adopted rows');
        const opened = openDatabase(fsPathOf(file), OLD);
        assert.equal(opened.kind, 'newer-store');
        opened.db.close();
        const reader = openForRole(fsPathOf(file), OLD, 'reader');
        if (reader.kind === 'ready') {
            storeOver(reader.db).close();
        } else if (reader.kind === 'stale-store') {
            reader.close();
        } else {
            reader.db.close();
        }
        assert.deepEqual(seenOf(file), before);
        const left = readdirSync(dir).toSorted();
        assert.deepEqual(left.filter((name) => !['tab-recap.db', 'tab-recap.db-shm', 'tab-recap.db-wal'].includes(name)), []);
        if (left.includes('tab-recap.db-wal')) {
            assert.equal(statSync(`${file}-wal`).size, 0);
        }
        copyFileSync(file, join(spare, 'after.db'));
        assert.deepEqual(dumpOf(join(spare, 'after.db')), dumped);
    } finally {
        rmSync(dir, { recursive: true, force: true });
        rmSync(spare, { recursive: true, force: true });
    }
});
