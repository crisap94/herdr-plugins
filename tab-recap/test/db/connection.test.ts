import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, relative } from 'node:path';
import { connect } from '@stateforge-labs/session-ledger-sqlite/unstable/connection.ts';
import { openFixture, scratchDir } from './support.ts';

const CONNECTION = import.meta.resolve('@stateforge-labs/session-ledger-sqlite/unstable/connection.ts');

const parentFile = (dir: string): string => join(dir, 'lock.db');

function child(script: string): Promise<{ code: number | null; stderr: string }> {
    return new Promise((resolve) => {
        const proc = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'ignore', 'pipe'] });
        let stderr = '';
        proc.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
        proc.on('exit', (code) => resolve({ code, stderr }));
    });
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

test('a second process waits out a 300 ms writer and then commits', async () => {
    const dir = scratchDir('connection-contend-ok');
    try {
        const path = parentFile(dir);
        const parent = connect(path);
        parent.exec('CREATE TABLE t (x INTEGER)');
        parent.exec('BEGIN IMMEDIATE');
        const script = `import { connect, writeTransaction } from ${JSON.stringify(CONNECTION)};\nconst db = connect(${JSON.stringify(path)});\nwriteTransaction(db, () => db.exec('INSERT INTO t VALUES (1)'));\ndb.close();`;
        const run = child(script);
        setTimeout(() => parent.exec('COMMIT'), 300);
        const result = await run;
        parent.close();
        assert.equal(result.code, 0, result.stderr);
        const check = connect(path);
        assert.equal(check.prepare('SELECT count(*) AS n FROM t').get()?.n, 1);
        check.close();
    } finally {
        rmSync(dir, { recursive: true });
    }
});

test('a second process gives up on a 2 s writer with SQLITE_BUSY', async () => {
    const dir = scratchDir('connection-contend-busy');
    try {
        const path = parentFile(dir);
        const parent = connect(path);
        parent.exec('CREATE TABLE t (x INTEGER)');
        parent.exec('BEGIN IMMEDIATE');
        const script = `import { connect, writeTransaction } from ${JSON.stringify(CONNECTION)};\nconst db = connect(${JSON.stringify(path)});\nwriteTransaction(db, () => db.exec('INSERT INTO t VALUES (1)'));`;
        const result = await child(script);
        parent.exec('COMMIT');
        parent.close();
        assert.notEqual(result.code, 0);
        assert.match(result.stderr, /database is locked|SQLITE_BUSY/);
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
