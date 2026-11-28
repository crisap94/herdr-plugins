import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { backupPath } from '@stateforge-labs/session-ledger-sqlite/unstable/backup.ts';
import { versionOf } from '@stateforge-labs/session-ledger-sqlite/unstable/migrate.ts';
import { must, parseDirectory, textOf } from '@stateforge-labs/session-ledger';
import { databaseFile, openStoreAt } from '#src/adapters/db/database.ts';
import { openDatabase } from '#src/adapters/db/open.ts';
import { codeVersion } from '#src/adapters/os/plugin-version.ts';
import { MIGRATIONS } from '#src/adapters/db/schema/index.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { daemonWorld, type DaemonWorld, type Ran } from '../support/daemon-world.ts';

const PLUGIN = join(import.meta.dirname, '..', '..', '..');
const DESKTOP_ENTRY = join(PLUGIN, 'bin', 'tab-recap-desktop.mjs');
const LATEST = MIGRATIONS.length;

describe('old code meets a database written by a newer plugin', () => {
    let world: DaemonWorld;
    let file: string;
    let backup: string;
    let refusal: string;
    let pristine: string;

    const desktop = (...args: readonly string[]): Promise<Ran> => new Promise((resolve) => {
        const child = spawn(process.execPath, [DESKTOP_ENTRY, ...args], { cwd: PLUGIN, env: world.env, stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
        child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
        const timer = setTimeout(() => { child.kill('SIGKILL'); }, 20_000);
        child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    });

    const versionOnDisk = (): number => {
        const db = new Database(file, { readonly: true });
        const found = versionOf(db);
        db.close();
        return found;
    };

    const contentsOnDisk = (): string => {
        const db = new Database(file, { readonly: true });
        const schema = db.prepare('SELECT type, name, sql FROM sqlite_master ORDER BY type, name').all().map((row) => ({ type: String(row['type']), name: String(row['name']), sql: row['sql'] === null ? null : String(row['sql']) }));
        const rows = schema.filter((each) => each.type === 'table').map((each) => [each.name, db.prepare(`SELECT * FROM "${each.name}"`).all().map((row) => JSON.stringify(row)).toSorted()]);
        const found = JSON.stringify({ version: versionOf(db), schema, rows });
        db.close();
        return found;
    };

    const refused = (ran: Ran): void => {
        assert.equal(ran.code, 1, ran.stderr);
        assert.equal(ran.stdout, '');
        assert.ok(ran.stderr.startsWith(`tab-recap: 1 — ${refusal}\n`), ran.stderr);
    };

    before(async () => {
        world = await daemonWorld();
        file = join(world.stateDir, 'tab-recap.db');
        openDatabase(fsPathOf(file), MIGRATIONS.slice(0, -1)).db.close();
        const store = openStoreAt(databaseFile(must(parseDirectory(world.stateDir))), { daemonVersion: textOf('1.0.0') });
        if (store.kind !== 'ready') {
            assert.fail(`the fixture store is ${store.kind}`);
        }
        store.close();
        const db = new Database(file);
        db.exec(`PRAGMA user_version = ${LATEST + 1}`);
        db.close();
        backup = backupPath(file, LATEST - 1);
        refusal = `database is newer than this plugin — restore ${backup} or upgrade`;
        pristine = contentsOnDisk();
    });

    after(async () => {
        await world.close();
    });

    test('the fixture is a database one version ahead of this code, with the backup its upgrade left', { timeout: 30_000 }, () => {
        assert.equal(versionOnDisk(), LATEST + 1);
        assert.ok(existsSync(backup));
    });

    test('column, columns and refresh exit 1, name the backup, and queue nothing', { timeout: 30_000 }, async () => {
        for (const word of ['column', 'columns', 'refresh']) {
            refused(await world.command(word));
        }
    });

    test('compact with a note exits 1 and names the backup before it says nothing was requested', { timeout: 30_000 }, async () => {
        const ran = await world.command('compact', '--note', 'keep the plan');
        refused(ran);
        assert.match(ran.stderr, /the compaction was not requested \(unreadable: the state store is not ready\)\n$/);
    });

    test('a handoff to a running daemon exits 1 and names the backup', { timeout: 30_000 }, async () => {
        const idle = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
        try {
            writeFileSync(join(world.stateDir, 'daemon.pid'), `${idle.pid}\n`);
            writeFileSync(join(world.stateDir, 'daemon.version'), `${codeVersion()}\n`);
            refused(await world.command('handoff', '--from', 'w1:p1', '--to', 'w1:p2'));
        } finally {
            idle.kill();
            rmSync(join(world.stateDir, 'daemon.pid'), { force: true });
            rmSync(join(world.stateDir, 'daemon.version'), { force: true });
        }
    });

    test('autocompact and eval exit 1 and name the backup', { timeout: 30_000 }, async () => {
        refused(await world.command('autocompact'));
        refused(await world.command('eval', '--sample', '1'));
    });

    test('the desktop commands refresh and doc exit 1 and name the backup', { timeout: 30_000 }, async () => {
        refused(await desktop('refresh', 'w1:t1'));
        refused(await desktop('doc', 'w1:t1'));
    });

    test('the daemon exits 1, logs the same refusal, tells the user, and leaves no pidfile entry', { timeout: 30_000 }, async () => {
        const child = world.daemon();
        assert.equal(await child.exited, 1);
        assert.ok(world.log().includes(`tab-recap: ${refusal}`), world.log());
        const shown = world.herdr.requests().filter((request) => request.method === 'notification.show');
        assert.ok(shown.some((request) => JSON.stringify(request.params).includes(backup)));
        assert.equal(world.pidfile().pid, null);
    });

    test('the newer database is left exactly as it was: its version, its schema and every row', { timeout: 30_000 }, () => {
        assert.equal(versionOnDisk(), LATEST + 1);
        assert.equal(contentsOnDisk(), pristine);
    });
});
