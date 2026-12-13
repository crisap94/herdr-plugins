import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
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
import { fakeCliDeps, runCli } from '#test/support/cli-in-process.ts';
import { FakeProcessTable, processRow } from '#test/support/fake-process-table.ts';
import { runDesktopInThread } from '#test/support/cli-thread.ts';
import { NEEDS_DAEMON, olderLine } from '../../../bin/api/fallback.ts';

const DAEMON_PID = 4242;
const DAEMON_COMMAND = 'bun /opt/tab-recap/src/daemon/launch.mjs';
const LATEST = MIGRATIONS.length;

describe('old code meets a database written by a newer plugin', () => {
    let world: DaemonWorld;
    let file: string;
    let backup: string;
    let refusal: string;
    let pristine: string;

    const desktop = async (...args: readonly string[]): Promise<Ran> => {
        const done = await runDesktopInThread(args, { ...world.env, TAB_RECAP_STATE: join(world.stateDir, 'desktop') });
        return { code: done.status, stdout: done.stdout, stderr: done.stderr };
    };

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

    const refused = (ran: Ran, line = `tab-recap: 1 — ${refusal}`): void => {
        assert.equal(ran.code, 1, ran.stderr);
        assert.equal(ran.stdout, '');
        assert.ok(ran.stderr.startsWith(`${line}\n`), ran.stderr);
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

    test('local column, columns and refresh paths exit 1 and ask for the daemon without inspecting the database', { timeout: 30_000 }, async () => {
        for (const word of ['column', 'columns', 'refresh']) {
            refused(await world.command(word), NEEDS_DAEMON);
        }
    });

    test('the local compact path exits 1 and asks for the daemon without inspecting the database', { timeout: 30_000 }, async () => {
        const ran = await world.command('compact', '--note', 'keep the plan');
        refused(ran, NEEDS_DAEMON);
    });

    test('the local handoff path exits 1 and asks for a restart without inspecting the database', { timeout: 30_000 }, async () => {
        try {
            writeFileSync(join(world.stateDir, 'daemon.pid'), `${DAEMON_PID}\n`);
            writeFileSync(join(world.stateDir, 'daemon.version'), `${codeVersion()}\n`);
            const done = await runCli(['handoff', '--from', 'w1:p1', '--to', 'w1:p2'], { env: world.env }, fakeCliDeps(new FakeProcessTable([processRow(DAEMON_PID, DAEMON_COMMAND)])));
            refused({ code: done.status, stdout: done.stdout, stderr: done.stderr }, olderLine(codeVersion(), codeVersion() ?? '0.0.0'));
        } finally {
            rmSync(join(world.stateDir, 'daemon.pid'), { force: true });
            rmSync(join(world.stateDir, 'daemon.version'), { force: true });
        }
    });

    test('autocompact and eval exit 1 and name the backup', { timeout: 30_000 }, async () => {
        refused(await world.command('autocompact'));
        refused(await world.command('eval', '--sample', '1'));
    });

    test('the local desktop refresh asks for the daemon while offline doc still names the backup', { timeout: 30_000 }, async () => {
        refused(await desktop('refresh', 'w1:t1'), NEEDS_DAEMON);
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
