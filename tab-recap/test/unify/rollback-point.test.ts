import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { instant, must, parseDirectory } from '@stateforge-labs/session-ledger';
import { MIGRATIONS } from '#src/adapters/db/schema/index.ts';
import type { Migration } from '#src/adapters/db/schema/migration.ts';
import { checkPoint, pointsIn, takeRollbackPoint } from '#src/adapters/db/merge/rollback-point.ts';
import { openStateAt } from '#src/daemon/state.ts';
import type { Notice, NotifierPort } from '#src/ports/notifier.ts';
import { scratchDir } from '#test/db/support.ts';
import { storeAt, terminalFixture } from './prompt-world.ts';
import { dumpOf, type Dump } from './store-dump.ts';

const STALE = 'tab-recap.db.v20.20200101T000000Z';

const silent: NotifierPort = { notify: (): Promise<Notice> => Promise.resolve({ kind: 'shown' }) };

before(() => {
    process.env['TAB_RECAP_LOCALE'] = 'en';
});

function v20Root(dir: string, migrations: readonly Migration[] = MIGRATIONS.slice(0, 20)): string {
    const file = join(dir, 'tab-recap.db');
    const store = storeAt(file, migrations);
    terminalFixture(store);
    store.close();
    return file;
}

function dumpFromCopy(file: string, dir: string): Dump {
    const copy = join(dir, `dump-${readdirSync(dir).length}.db`);
    copyFileSync(file, copy);
    return dumpOf(copy);
}

const folderOf = (dir: string): string[] => (existsSync(join(dir, 'rollback')) ? readdirSync(join(dir, 'rollback')).toSorted() : []);

test('an upgrade takes a fresh rollback copy first', async () => {
    const dir = scratchDir('rollback-point');
    const spare = scratchDir('rollback-point-dumps');
    try {
        const file = v20Root(dir);
        const v20 = dumpFromCopy(file, spare);
        mkdirSync(join(dir, 'rollback'));
        writeFileSync(join(dir, 'rollback', STALE), 'stale point bytes');
        writeFileSync(join(dir, 'rollback', `${STALE}.sha256`), 'stale\n');
        writeFileSync(`${file}.v20.bak`, 'stale backup bytes');
        const lines: string[] = [];
        const store = await openStateAt(must(parseDirectory(dir)), silent, (line) => { lines.push(line); });
        assert.notEqual(store, null, lines.join('\n'));
        store?.close();
        const fresh = pointsIn(must(parseDirectory(dir))).filter((point) => !point.path.endsWith(STALE));
        assert.equal(fresh.length, 1);
        const [point] = fresh;
        if (point === undefined) {
            assert.fail('no fresh point');
        }
        assert.match(point.path, /\/rollback\/tab-recap\.db\.v20\.\d{8}T\d{6}Z$/);
        assert.equal(checkPoint(point), 'matches');
        assert.deepEqual(dumpFromCopy(point.path, spare), v20);
        assert.equal(readFileSync(join(dir, 'rollback', STALE), 'utf8'), 'stale point bytes');
        assert.equal(readFileSync(`${file}.v20.bak`, 'utf8'), 'stale backup bytes');
        assert.equal(dumpFromCopy(file, spare).version, MIGRATIONS.length);
        assert.match(lines.join('\n'), /took a rollback copy of the v20 store/);
    } finally {
        rmSync(dir, { recursive: true, force: true });
        rmSync(spare, { recursive: true, force: true });
    }
});

test('no rollback copy when nothing is upgraded', async () => {
    const dir = scratchDir('rollback-point-none');
    try {
        v20Root(dir, MIGRATIONS);
        const store = await openStateAt(must(parseDirectory(dir)), silent, () => undefined);
        assert.notEqual(store, null);
        store?.close();
        assert.deepEqual(folderOf(dir), []);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('a failed rollback copy stops the upgrade', async () => {
    const dir = scratchDir('rollback-point-failed');
    const spare = scratchDir('rollback-point-failed-dumps');
    try {
        const file = v20Root(dir);
        const v20 = dumpFromCopy(file, spare);
        writeFileSync(join(dir, 'rollback'), 'a file where the folder goes');
        const lines: string[] = [];
        const told: string[] = [];
        const notifier: NotifierPort = { notify: (_title, body): Promise<Notice> => { told.push(body); return Promise.resolve({ kind: 'shown' }); } };
        assert.equal(await openStateAt(must(parseDirectory(dir)), notifier, (line) => { lines.push(line); }), null);
        assert.match(lines.join('\n'), /^tab-recap: could not take a rollback copy before upgrading the store \(.+\); the store is untouched$/m);
        assert.equal(told.length, 1);
        const after = dumpFromCopy(file, spare);
        assert.equal(after.version, 20);
        assert.deepEqual(after, v20);
        assert.equal(readFileSync(join(dir, 'rollback'), 'utf8'), 'a file where the folder goes');
    } finally {
        rmSync(dir, { recursive: true, force: true });
        rmSync(spare, { recursive: true, force: true });
    }
});

test('only the three newest rollback points are kept, and nothing else in the folder is removed', async () => {
    const dir = scratchDir('rollback-point-prune');
    try {
        v20Root(dir);
        const folder = join(dir, 'rollback');
        mkdirSync(join(folder, 'set-aside-20200101T000000Z'), { recursive: true });
        for (const stamp of ['20200101T000000Z', '20200102T000000Z', '20200103T000000Z']) {
            writeFileSync(join(folder, `tab-recap.db.v19.${stamp}`), stamp);
            writeFileSync(join(folder, `tab-recap.db.v19.${stamp}.sha256`), 'x\n');
        }
        const store = await openStateAt(must(parseDirectory(dir)), silent, () => undefined);
        store?.close();
        const left = folderOf(dir);
        assert.ok(!left.includes('tab-recap.db.v19.20200101T000000Z'));
        assert.ok(!left.includes('tab-recap.db.v19.20200101T000000Z.sha256'));
        assert.ok(left.includes('tab-recap.db.v19.20200102T000000Z'));
        assert.ok(left.includes('tab-recap.db.v19.20200103T000000Z'));
        assert.ok(left.includes('set-aside-20200101T000000Z'));
        assert.equal(pointsIn(must(parseDirectory(dir))).length, 3);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('two rollback points taken in the same second both keep their own file', () => {
    const dir = scratchDir('rollback-point-same-second');
    try {
        v20Root(dir);
        const root = must(parseDirectory(dir));
        const now = instant(Date.UTC(2026, 10, 30, 1, 2, 3));
        const first = takeRollbackPoint(root, now);
        const second = takeRollbackPoint(root, now);
        assert.equal(first.kind, 'taken');
        assert.equal(second.kind, 'taken');
        assert.notEqual(first.point.path, second.point.path);
        assert.ok(second.point.takenAt > first.point.takenAt);
        assert.equal(checkPoint(first.point), 'matches');
        assert.equal(checkPoint(second.point), 'matches');
        assert.deepEqual(pointsIn(root).map((point) => point.path), [second.point.path, first.point.path]);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('a 22 to 23 upgrade leaves a rollback point, and restoring it gives a v22 store that 3.11 opens', async () => {
    const dir = scratchDir('rollback-point-23');
    const spare = scratchDir('rollback-point-23-dumps');
    try {
        const file = v20Root(dir, MIGRATIONS.slice(0, 22));
        const v22 = dumpFromCopy(file, spare);
        assert.equal(v22.version, 22);
        const store = await openStateAt(must(parseDirectory(dir)), silent, () => undefined);
        assert.notEqual(store, null);
        store?.close();
        const [point] = pointsIn(must(parseDirectory(dir)));
        if (point === undefined) {
            assert.fail('no rollback point for 22 to 23');
        }
        assert.match(point.path, /\/rollback\/tab-recap\.db\.v22\.\d{8}T\d{6}Z$/);
        assert.equal(checkPoint(point), 'matches');
        assert.equal(dumpFromCopy(file, spare).version, MIGRATIONS.length);
        const restored = join(spare, 'restored.db');
        copyFileSync(point.path, restored);
        const old = storeAt(restored, MIGRATIONS.slice(0, 22));
        old.close();
        assert.deepEqual(dumpFromCopy(restored, spare), v22);
    } finally {
        rmSync(dir, { recursive: true, force: true });
        rmSync(spare, { recursive: true, force: true });
    }
});
