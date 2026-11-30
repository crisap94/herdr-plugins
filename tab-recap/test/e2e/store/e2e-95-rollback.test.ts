import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { connect } from '@stateforge-labs/session-ledger-sqlite/unstable/connection.ts';
import { instant, must, parseDirectory, type Directory } from '@stateforge-labs/session-ledger';
import { mergeStore } from '#src/adapters/db/merge/store-merge.ts';
import { pointsIn, stampOf } from '#src/adapters/db/merge/rollback-point.ts';
import { rollBack } from '#src/adapters/db/merge/rollback.ts';
import { openDatabase } from '#src/adapters/db/open.ts';
import { MIGRATIONS } from '#src/adapters/db/schema/index.ts';
import { openStateAt } from '#src/daemon/state.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import type { Notice, NotifierPort } from '#src/ports/notifier.ts';
import { scratchDir } from '#test/db/support.ts';
import { desktopFixture, desktopTab, storeAt, terminalFixture } from '#test/unify/prompt-world.ts';
import { dumpOf, type Dump } from '#test/unify/store-dump.ts';
import { daemonWorld, type DaemonWorld } from '../support/daemon-world.ts';

const V20 = MIGRATIONS.slice(0, 20);
const STOP_FIRST = /^tab-recap: 1 — a tab-recap daemon is running: stop it first with tab-recap stop and tab-recap-desktop stop/m;
const NOTHING = /^tab-recap: 1 — there is no rollback copy to restore/m;
const silent: NotifierPort = { notify: (): Promise<Notice> => Promise.resolve({ kind: 'shown' }) };

const shaOf = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');

function treeOf(dir: string): readonly string[] {
    return readdirSync(dir, { recursive: true }).map(String).toSorted().map((name) => {
        const path = join(dir, name);
        const stat = statSync(path);
        return JSON.stringify([name, stat.isFile() ? shaOf(path) : 'dir', stat.size, stat.mtimeMs, stat.mode]);
    });
}

function settle(file: string): void {
    assert.equal(statSync(`${file}-wal`, { throwIfNoEntry: false })?.size ?? 0, 0);
    rmSync(`${file}-wal`, { force: true });
    rmSync(`${file}-shm`, { force: true });
}

async function upgrade(dir: Directory): Promise<void> {
    const lines: string[] = [];
    const store = await openStateAt(dir, silent, (line) => { lines.push(line); });
    assert.notEqual(store, null, lines.join('\n'));
    store?.close();
    settle(join(dir, 'tab-recap.db'));
    assert.equal(pointsIn(dir).length, 1);
}

describe('tab-recap rollback', () => {
    let world: DaemonWorld;
    let spare: string;
    let fakes: ChildProcess[];

    const root = (): Directory => must(parseDirectory(world.stateDir));
    const desktop = (): Directory => must(parseDirectory(join(world.stateDir, 'desktop')));
    const rootFile = (): string => join(world.stateDir, 'tab-recap.db');
    const desktopFile = (): string => join(desktop(), 'tab-recap.db');

    const dumpFromCopy = (file: string): Dump => {
        const copy = join(spare, `dump-${readdirSync(spare).length}.db`);
        copyFileSync(file, copy);
        if (existsSync(`${file}-wal`)) {
            copyFileSync(`${file}-wal`, `${copy}-wal`);
        }
        return dumpOf(copy);
    };

    const filled = (file: string, migrations: typeof MIGRATIONS, fill: typeof terminalFixture): Dump => {
        mkdirSync(join(file, '..'), { recursive: true });
        const store = storeAt(file, migrations);
        fill(store);
        store.close();
        settle(file);
        return dumpFromCopy(file);
    };

    const upgradedRoot = async (): Promise<Dump> => {
        const r20 = filled(rootFile(), V20, terminalFixture);
        await upgrade(root());
        return r20;
    };

    const fake = async (script: string): Promise<number> => {
        const dir = join(spare, 'fake');
        const path = join(dir, script);
        mkdirSync(join(path, '..'), { recursive: true });
        writeFileSync(path, 'setInterval(() => undefined, 1000);\n');
        const child = spawn(process.execPath, [path], { stdio: 'ignore', env: world.env });
        fakes.push(child);
        await new Promise((resolve) => { child.once('spawn', resolve); });
        const pid = child.pid ?? 0;
        assert.ok(pid > 0);
        return pid;
    };

    beforeEach(async () => {
        world = await daemonWorld({ run: 'process' });
        spare = scratchDir('e2e-95');
        fakes = [];
    });

    afterEach(async () => {
        for (const child of fakes) {
            child.kill('SIGKILL');
        }
        await world.close();
        rmSync(spare, { recursive: true, force: true });
    });

    test('rollback restores the root store and sets the current one aside', { timeout: 60_000 }, async () => {
        const r20 = await upgradedRoot();
        const [point] = pointsIn(root());
        filled(desktopFile(), MIGRATIONS, desktopFixture);
        const merged = mergeStore({ root: root(), from: desktop(), now: instant(Date.now()), log: () => undefined, precondition: 'the caller holds the daemon lock and no daemon has the desktop store open' });
        assert.equal(merged.kind, 'merged');
        const store = storeAt(rootFile());
        desktopTab(store, { tab: 'w3:t1', pane: 'w3:p1', workspace: 'w3' });
        store.close();
        const desktopSha = shaOf(desktopFile());
        chmodSync(desktopFile(), 0o444);
        writeFileSync(join(desktop(), 'disabled'), '');
        writeFileSync(join(world.stateDir, 'disabled'), 'stopped by tab-recap stop\n');
        const ran = await world.command('rollback');
        assert.equal(ran.code, 0, ran.stderr);
        const restored = dumpFromCopy(rootFile());
        assert.deepEqual(restored, r20);
        assert.equal(restored.version, 20);
        const asides = readdirSync(join(world.stateDir, 'rollback')).filter((name) => name.startsWith('set-aside-'));
        assert.equal(asides.length, 1);
        const aside = join(world.stateDir, 'rollback', asides[0] ?? '');
        const setAside = dumpFromCopy(join(aside, 'tab-recap.db'));
        assert.equal(setAside.version, MIGRATIONS.length);
        assert.ok(setAside.tables['tab']?.some((row) => row.includes('w3:t1')));
        assert.ok(setAside.tables['merged_store']?.length === 1);
        assert.equal(statSync(desktopFile()).mode & 0o777, 0o644);
        assert.equal(shaOf(desktopFile()), desktopSha);
        assert.ok(!existsSync(join(desktop(), 'disabled')));
        assert.equal(readFileSync(join(world.stateDir, 'disabled'), 'utf8'), 'stopped by tab-recap stop\n');
        assert.ok(point !== undefined);
        assert.ok(ran.stdout.includes(new Date(point.takenAt).toISOString()), ran.stdout);
        assert.ok(ran.stdout.includes(aside), ran.stdout);
        assert.match(ran.stdout, /^tab-recap: .*tab-recap start.*$/m);
        const db = connect(rootFile());
        try {
            assert.deepEqual(db.prepare('PRAGMA journal_mode').get(), { journal_mode: 'wal' });
        } finally {
            db.close();
        }
    });

    test('rollback sets a leftover -wal and -shm aside with the store, not beside the restored copy', { timeout: 60_000 }, async () => {
        const r20 = await upgradedRoot();
        const db = connect(rootFile());
        try {
            db.exec('PRAGMA wal_autocheckpoint = 0');
            db.exec('CREATE TABLE stale_wal (x TEXT)');
            db.exec("INSERT INTO stale_wal VALUES ('only in the wal')");
            copyFileSync(`${rootFile()}-wal`, join(spare, 'left-wal'));
        } finally {
            db.close();
        }
        copyFileSync(join(spare, 'left-wal'), `${rootFile()}-wal`);
        writeFileSync(`${rootFile()}-shm`, Buffer.alloc(32_768));
        assert.ok(statSync(`${rootFile()}-wal`).size > 0);
        const walSha = shaOf(`${rootFile()}-wal`);
        const shmSha = shaOf(`${rootFile()}-shm`);
        const ran = await world.command('rollback');
        assert.equal(ran.code, 0, ran.stderr);
        const asides = readdirSync(join(world.stateDir, 'rollback')).filter((name) => name.startsWith('set-aside-'));
        assert.equal(asides.length, 1);
        const aside = join(world.stateDir, 'rollback', asides[0] ?? '');
        assert.equal(shaOf(join(aside, 'tab-recap.db-wal')), walSha);
        assert.equal(shaOf(join(aside, 'tab-recap.db-shm')), shmSha);
        assert.ok(!existsSync(`${rootFile()}-wal`));
        assert.ok(!existsSync(`${rootFile()}-shm`));
        assert.deepEqual(dumpFromCopy(rootFile()), r20);
    });

    test('rollback refuses while a daemon runs',{ timeout: 60_000 }, async () => {
        await upgradedRoot();
        const before = treeOf(world.stateDir);
        const daemon = await fake(join('daemon', 'launch.mjs'));
        writeFileSync(join(world.stateDir, 'daemon.pid'), `${daemon}\n`);
        const named = treeOf(world.stateDir);
        const byPid = await world.command('rollback');
        assert.equal(byPid.code, 1);
        assert.match(byPid.stderr, STOP_FIRST);
        assert.deepEqual(treeOf(world.stateDir), named);
        rmSync(join(world.stateDir, 'daemon.pid'));
        writeFileSync(join(world.stateDir, 'daemon.lock'), `${daemon}\nholder line two\n`);
        const locked = treeOf(world.stateDir);
        const byLock = await world.command('rollback');
        assert.equal(byLock.code, 1);
        assert.match(byLock.stderr, STOP_FIRST);
        assert.deepEqual(treeOf(world.stateDir), locked);
        rmSync(join(world.stateDir, 'daemon.lock'));
        mkdirSync(desktop(), { recursive: true });
        writeFileSync(join(desktop(), 'daemon.pid'), `${daemon}\n`);
        const desktopNamed = treeOf(world.stateDir);
        const byDesktop = await world.command('rollback');
        assert.equal(byDesktop.code, 1);
        assert.match(byDesktop.stderr, STOP_FIRST);
        assert.deepEqual(treeOf(world.stateDir), desktopNamed);
        rmSync(desktop(), { recursive: true });
        assert.deepEqual(treeOf(world.stateDir), before);
        const other = await fake('other.mjs');
        writeFileSync(join(world.stateDir, 'daemon.pid'), `${other}\n`);
        const proceeds = await world.command('rollback');
        assert.equal(proceeds.code, 0, proceeds.stderr);
        assert.equal(dumpFromCopy(rootFile()).version, 20);
    });

    test('rollback also restores a desktop store this release migrated', { timeout: 60_000 }, async () => {
        filled(desktopFile(), V20, desktopFixture);
        await upgrade(desktop());
        await upgradedRoot();
        const [rootPoint] = pointsIn(root());
        const [desktopPoint] = pointsIn(desktop());
        assert.ok(rootPoint !== undefined && desktopPoint !== undefined);
        const ran = await world.command('rollback');
        assert.equal(ran.code, 0, ran.stderr);
        assert.equal(shaOf(rootFile()), shaOf(rootPoint.path));
        assert.equal(shaOf(desktopFile()), shaOf(desktopPoint.path));
        for (const dir of [root(), desktop()]) {
            const asides = readdirSync(join(dir, 'rollback')).filter((name) => name.startsWith('set-aside-'));
            assert.equal(asides.length, 1, dir);
            assert.equal(dumpFromCopy(join(dir, 'rollback', asides[0] ?? '', 'tab-recap.db')).version, MIGRATIONS.length);
            const copy = join(spare, `old-${readdirSync(spare).length}.db`);
            copyFileSync(join(dir, 'tab-recap.db'), copy);
            const opened = openDatabase(fsPathOf(copy), V20);
            assert.equal(opened.kind, 'ready');
            opened.db.close();
        }
        assert.equal(ran.stdout.match(/^tab-recap: restored /gm)?.length, 2, ran.stdout);
    });

    test('a desktop restore that fails puts the root store back as it was', { timeout: 60_000 }, async () => {
        filled(desktopFile(), V20, desktopFixture);
        await upgrade(desktop());
        await upgradedRoot();
        const rootBefore = shaOf(rootFile());
        const desktopBefore = shaOf(desktopFile());
        const rootTree = readdirSync(join(world.stateDir, 'rollback')).toSorted();
        const desktopTree = readdirSync(join(desktop(), 'rollback')).toSorted();
        const now = instant(Date.now());
        writeFileSync(join(desktop(), 'rollback', `set-aside-${stampOf(now)}`), '');
        const rolled = rollBack(root(), () => 'gone', now);
        assert.equal(rolled.kind, 'failed');
        assert.equal(shaOf(rootFile()), rootBefore);
        assert.equal(shaOf(desktopFile()), desktopBefore);
        assert.deepEqual(readdirSync(join(world.stateDir, 'rollback')).toSorted(), rootTree);
        assert.deepEqual(readdirSync(join(desktop(), 'rollback')).toSorted(), [...desktopTree, `set-aside-${stampOf(now)}`].toSorted());
    });

    test('rollback leaves an unopened desktop store alone', { timeout: 60_000 }, async () => {
        await upgradedRoot();
        filled(desktopFile(), MIGRATIONS, desktopFixture);
        chmodSync(desktopFile(), 0o444);
        const sha = shaOf(desktopFile());
        const ran = await world.command('rollback');
        assert.equal(ran.code, 0, ran.stderr);
        assert.equal(shaOf(desktopFile()), sha);
        assert.equal(statSync(desktopFile()).mode & 0o777, 0o644);
        assert.ok(!existsSync(join(desktop(), 'rollback')));
    });

    test('rollback refuses a point whose sha256 does not match', { timeout: 60_000 }, async () => {
        await upgradedRoot();
        const [point] = pointsIn(root());
        assert.ok(point !== undefined);
        const bytes = readFileSync(point.path);
        bytes[bytes.length - 1] = (bytes.at(-1) ?? 0) ^ 0xff;
        writeFileSync(point.path, bytes);
        const before = treeOf(world.stateDir);
        const ran = await world.command('rollback');
        assert.equal(ran.code, 1);
        assert.match(ran.stderr, NOTHING);
        assert.deepEqual(treeOf(world.stateDir), before);
    });

    test('rollback restores the newest of several points', { timeout: 60_000 }, async () => {
        const r20 = await upgradedRoot();
        const [newest] = pointsIn(root());
        assert.ok(newest !== undefined);
        const older = join(spare, 'older.db');
        storeAt(older, V20).close();
        settle(older);
        const olderPoint = join(world.stateDir, 'rollback', 'tab-recap.db.v20.20000101T000000Z');
        copyFileSync(older, olderPoint);
        writeFileSync(`${olderPoint}.sha256`, `${shaOf(olderPoint)}\n`);
        assert.notEqual(shaOf(olderPoint), shaOf(newest.path));
        assert.equal(pointsIn(root()).length, 2);
        const ran = await world.command('rollback');
        assert.equal(ran.code, 0, ran.stderr);
        assert.equal(shaOf(rootFile()), shaOf(newest.path));
        assert.deepEqual(dumpFromCopy(rootFile()), r20);
    });

    test('rollback leaves the desktop store alone when its point does not match', { timeout: 60_000 }, async () => {
        filled(desktopFile(), V20, desktopFixture);
        await upgrade(desktop());
        await upgradedRoot();
        const [rootPoint] = pointsIn(root());
        const [desktopPoint] = pointsIn(desktop());
        assert.ok(rootPoint !== undefined && desktopPoint !== undefined);
        const bytes = readFileSync(desktopPoint.path);
        bytes[bytes.length - 1] = (bytes.at(-1) ?? 0) ^ 0xff;
        writeFileSync(desktopPoint.path, bytes);
        const desktopSha = shaOf(desktopFile());
        const desktopRollback = treeOf(join(desktop(), 'rollback'));
        const ran = await world.command('rollback');
        assert.equal(ran.code, 0, ran.stderr);
        assert.equal(shaOf(rootFile()), shaOf(rootPoint.path));
        assert.equal(shaOf(desktopFile()), desktopSha);
        assert.deepEqual(treeOf(join(desktop(), 'rollback')), desktopRollback);
        assert.equal(ran.stdout.match(/^tab-recap: restored /gm)?.length, 1, ran.stdout);
    });
});
