import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { connect } from '@stateforge-labs/session-ledger-sqlite/unstable/connection.ts';
import { migrate } from '@stateforge-labs/session-ledger-sqlite/unstable/migrate.ts';
import { MIGRATIONS } from '#src/adapters/db/schema/index.ts';
import { DESKTOP_ONE } from '#test/unify/prompt-world.ts';
import { dumpOf } from '#test/unify/store-dump.ts';
import { OLD_OPEN, PLUGIN, alive, lockPid, modeOf, pidIn, readText, rows, shaOf, switchWorld, until, type SwitchWorld } from '../support/switch-world.ts';

const WEDGED_MS = 180_000;
const OLD = MIGRATIONS.slice(0, 20);

const beatOf = (root: string): number => statSync(join(root, 'daemon.beat'), { throwIfNoEntry: false })?.mtimeMs ?? 0;

const oldStarterSeesRunning = (root: string, now: number): boolean => {
    const pid = pidIn(root);
    return pid !== null && alive(pid) && now - beatOf(root) < WEDGED_MS;
};

describe('old binaries after the switch', () => {
    let at: SwitchWorld;
    let daemon = 0;

    before(async () => {
        at = await switchWorld();
        const ran = await at.desktopCommand('ensure');
        assert.equal(ran.code, 0, ran.stderr);
        await until(() => rows(at.rootFile, 'SELECT at FROM merged_store').length === 1 && lockPid(at.root) !== null, 'the switch ran', () => at.log());
        daemon = lockPid(at.root) ?? 0;
        await until(() => readText(join(at.desktop, 'gui', 'index.json')).includes(DESKTOP_ONE), 'the GUI is up', () => at.log());
    });

    after(async () => {
        await at.close();
    });

    test('old starters see a running daemon', { timeout: 60_000 }, async () => {
        for (const ahead of [0, 5_000, 65_000]) {
            const seen = [at.root, at.desktop].map(beatOf);
            await until(() => beatOf(at.root) > (seen[0] ?? 0) && beatOf(at.desktop) > (seen[1] ?? 0), 'both beats advance each poll', () => at.log());
            for (const root of [at.root, at.desktop]) {
                assert.equal(pidIn(root), daemon, root);
                assert.ok(oldStarterSeesRunning(root, Date.now() + ahead), `${root} at +${ahead} ms`);
            }
        }
    });

    test('an old daemon that meets the v22 store changes no byte of it', { timeout: 60_000 }, async () => {
        const archive = shaOf(at.desktopFile);
        assert.equal((await at.desktopCommand('stop')).code, 0);
        assert.equal((await at.columns.world.command('stop')).code, 0);
        await until(() => !alive(daemon), 'the daemon stopped', () => at.log());
        const was = statSync(at.rootFile);
        const sha = shaOf(at.rootFile);
        const dump = dumpOf(at.rootFile);
        const opened = spawnSync(process.execPath, [OLD_OPEN, at.rootFile], { cwd: PLUGIN, env: at.env, encoding: 'utf8' });
        assert.equal(opened.status, 0, opened.stderr);
        assert.match(opened.stdout, /^newer-store /);
        const now = statSync(at.rootFile);
        assert.deepEqual([shaOf(at.rootFile), now.size, now.mtimeMs], [sha, was.size, was.mtimeMs]);
        assert.deepEqual(dumpOf(at.rootFile), dump);
        if (existsSync(`${at.rootFile}-wal`)) {
            assert.equal(statSync(`${at.rootFile}-wal`).size, 0);
        }
        assert.equal(shaOf(at.desktopFile), archive);
    });

    test('an old desktop daemon started on the archive cannot change it', { timeout: 30_000 }, () => {
        assert.equal(modeOf(at.desktopFile), 0o444);
        const sha = shaOf(at.desktopFile);
        const db = connect(at.desktopFile);
        try {
            migrate(db, OLD);
            assert.throws(() => { db.prepare("INSERT INTO request (id, at, kind, target) VALUES (randomblob(16), 1, 'refresh', 'x')").run(); }, /readonly/);
        } finally {
            db.close();
        }
        assert.equal(shaOf(at.desktopFile), sha);
    });
});
