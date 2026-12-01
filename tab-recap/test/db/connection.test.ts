import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, relative } from 'node:path';
import { connect } from '@stateforge-labs/session-ledger-sqlite/unstable/connection.ts';
import { startThread } from '#test/support/threads.ts';
import { openFixture, scratchDir } from './support.ts';

const parentFile = (dir: string): string => join(dir, 'lock.db');

function insertFromAnotherThread(path: string): Promise<void> {
    return startThread(new URL('./connection.thread.ts', import.meta.url), path);
}

test('openFixture turns foreign keys on too', () => {
    const db = openFixture();
    try {
        db.exec('CREATE TABLE parent (id INTEGER PRIMARY KEY)');
        db.exec('CREATE TABLE kid (parent INTEGER REFERENCES parent(id))');
        assert.throws(() => db.exec('INSERT INTO kid VALUES (99)'), /FOREIGN KEY/);
    } finally {
        db.close();
    }
});

test('a second connection on another thread waits out a 300 ms writer and then commits', async () => {
    const dir = scratchDir('connection-contend-ok');
    try {
        const path = parentFile(dir);
        const parent = connect(path);
        parent.exec('CREATE TABLE t (x INTEGER)');
        parent.exec('BEGIN IMMEDIATE');
        const run = insertFromAnotherThread(path);
        setTimeout(() => parent.exec('COMMIT'), 300);
        await run;
        parent.close();
        const check = connect(path);
        assert.equal(check.prepare('SELECT count(*) AS n FROM t').get()?.n, 1);
        check.close();
    } finally {
        rmSync(dir, { recursive: true });
    }
});

test('a second connection on another thread gives up on a 2 s writer with SQLITE_BUSY', async () => {
    const dir = scratchDir('connection-contend-busy');
    try {
        const path = parentFile(dir);
        const parent = connect(path);
        parent.exec('CREATE TABLE t (x INTEGER)');
        parent.exec('BEGIN IMMEDIATE');
        const blocked = await insertFromAnotherThread(path).then(() => null, (error: unknown) => String(error));
        parent.exec('COMMIT');
        parent.close();
        assert.match(blocked ?? '', /database is locked|SQLITE_BUSY/);
    } finally {
        rmSync(dir, { recursive: true });
    }
});

const SOURCE = new URL('../../', import.meta.url);
const FROZEN = new Set([
    'src/adapters/db/schema/003-request.ts',
    'src/adapters/db/schema/006-ledger.ts',
    'src/adapters/db/schema/007-request.ts',
    'src/adapters/db/schema/012-herdr-events.ts',
    'src/adapters/db/schema/017-handoff.ts',
    'src/adapters/db/schema/migration.ts',
    'src/adapters/db/import/import-facts.ts',
    'test/db/connection.test.ts',
]);

function sources(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
            return sources(full);
        }
        return entry.name.endsWith('.ts') ? [full] : [];
    });
}

test('node:sqlite is gone from src and test, except the frozen schema and the migration bridge', () => {
    const needle = ['node', 'sqlite'].join(':');
    const root = SOURCE.pathname;
    const offenders = [...sources(join(root, 'src')), ...sources(join(root, 'test'))]
        .map((file) => relative(root, file))
        .filter((file) => !FROZEN.has(file))
        .filter((file) => readFileSync(join(root, file), 'utf8').includes(needle));
    assert.deepEqual(offenders, []);
});
