import { runScriptInThread } from '#test/support/cli-thread.ts';
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { dirname, join } from 'node:path';
import { en } from '#src/i18n/en.ts';
import { MIGRATIONS } from '#src/adapters/db/schema/index.ts';
import { DESKTOP_ONE, DESKTOP_TWO, storeAt } from '#test/unify/prompt-world.ts';
import { missingRows, sameRows, type Dump } from '#test/unify/store-dump.ts';
import { ensureDaemon, type EnsureOptions } from '../../../bin/ensure-daemon.ts';
import { lineOf } from '#test/support/launch-line.ts';
import { must, parseDirectory } from '@stateforge-labs/session-ledger';
import { mergeDesktopStore } from '#src/daemon/state.ts';
import type { Notice, NotifierPort } from '#src/ports/notifier.ts';
import { scratchDir } from '#test/db/support.ts';
import {
    OLD_OPEN, REWRITTEN, SESSION, TERMINAL_TAB, WITHIN, liveState, lockPid, modeOf, nap, pidIn, raw, readText, rows, shaOf, switchWorld, until, type SwitchWorld,
} from '../support/switch-world.ts';

const LAUNCHER = join(import.meta.dirname, 'never-spawned');
const OLD = MIGRATIONS.slice(0, 20);

const unionOf = (...lists: readonly (readonly string[] | undefined)[]): readonly string[] => [...new Set(lists.flatMap((list) => list ?? []))].toSorted();

function hook(socket: string, body: Readonly<Record<string, unknown>>): Promise<number> {
    return new Promise((resolve, reject) => {
        const sent = request({ socketPath: socket, method: 'POST', path: '/hook/claude', headers: { host: 'localhost', 'content-type': 'application/json' } }, (response) => {
            response.resume();
            response.on('end', () => { resolve(response.statusCode ?? 0); });
        });
        sent.on('error', reject);
        sent.end(JSON.stringify(body));
    });
}

const CLOSING: ReadonlySet<string> = new Set(['chapter', 'closed_lane']);
const READ_WHILE_UP: ReadonlySet<string> = new Set(['transcript']);

const TERMINAL_TAB_ID = /^w\d+:t\d+$/;

const tabIdOf = (row: string): string => {
    const cells: unknown = JSON.parse(row);
    const found = Array.isArray(cells) ? cells.find((cell: unknown) => Array.isArray(cell) && cell[0] === 'tab_id') : undefined;
    return Array.isArray(found) ? String(found[1]) : '';
};

const addedTabs = (was: Dump, now: Dump, table: string): readonly string[] => {
    const had = new Set(was.tables[table] ?? []);
    return (now.tables[table] ?? []).filter((row) => !had.has(row)).map(tabIdOf);
};

const factIdsIn = (file: string): readonly string[] => rows(file, 'SELECT hex(id) AS id FROM fact').map((row) => String(row['id']));

const sharedFactIds = (root: string, desktop: string): readonly string[] => {
    const inRoot = new Set(factIdsIn(root));
    return factIdsIn(desktop).filter((id) => inRoot.has(id));
};

const upLines = (log: string): number => [...log.matchAll(/daemon \d+ up, state in /g)].length;

describe('the switch to one daemon', () => {
    let at: SwitchWorld;
    let r0: Dump;
    let d0: Dump;
    let daemon = 0;
    let desktopSha = '';

    before(async () => {
        at = await switchWorld();
        r0 = at.copyDump(at.rootFile);
        d0 = at.copyDump(at.desktopFile);
        desktopSha = shaOf(at.desktopFile);
    });

    after(async () => {
        await at.close();
    });

    test('a mod ensure stops both old daemons, merges, and serves both hosts', { timeout: 90_000 }, async () => {
        const fakes = await at.oldDaemons(2_000);
        const ran = await at.desktopCommand('ensure');
        assert.equal(ran.code, 0, ran.stderr);
        for (const fake of fakes) {
            assert.deepEqual(await fake.exited, { code: 0, signal: null });
        }
        await until(() => upLines(at.log()) === 1 && lockPid(at.root) !== null, 'the new daemon came up', () => at.log());
        daemon = lockPid(at.root) ?? 0;
        assert.ok(at.alive(daemon));
        await until(() => readText(join(at.desktop, 'gui', 'index.json')).includes(DESKTOP_ONE), 'the GUI lists the merged desktop tab', () => at.log());
        await at.columns.awaitRequest('plugin.pane.open');
        const opens = at.columns.requests('plugin.pane.open').map((each) => JSON.stringify(each.params));
        assert.ok(opens.some((params) => params.includes('"TAB_RECAP_TAB":"w1:t1"')), opens.join('\n'));
        const merged = rows(at.rootFile, 'SELECT at FROM merged_store');
        assert.equal(merged.length, 1);
        assert.ok(statSync(join(at.desktop, 'gui', 'index.json')).mtimeMs >= Number(merged[0]?.['at'] ?? Infinity), 'the GUI published after the merge');
        const now = at.copyDump(at.rootFile);
        for (const table of Object.keys(r0.tables).filter((name) => !REWRITTEN.has(name))) {
            assert.deepEqual(missingRows({ version: 0, tables: { [table]: unionOf(r0.tables[table], d0.tables[table]) } }, now, table), [], table);
        }
        assert.deepEqual(at.daemonsIn(at.root), [daemon]);
        assert.deepEqual(at.daemonsIn(at.desktop), []);
        assert.equal(shaOf(at.desktopFile), desktopSha);
        assert.equal(modeOf(at.desktopFile), 0o444);
        assert.equal(existsSync(join(at.desktop, 'daemon.lock')), false);
        assert.equal(pidIn(at.desktop), daemon);
        const requests = rows(at.rootFile, "SELECT id FROM request WHERE target = ?", DESKTOP_ONE).length;
        const asked = await at.desktopCommand('refresh', DESKTOP_ONE);
        assert.equal(asked.code, 0, asked.stderr);
        await until(() => rows(at.rootFile, "SELECT id FROM request WHERE target = ?", DESKTOP_ONE).length > requests || /\(requested\)/.test(at.log()), 'the refresh reached the root store', () => at.log());
        assert.equal(shaOf(at.desktopFile), desktopSha);
        assert.equal(existsSync(`${at.desktopFile}-wal`), false);
    });

    test('hooks for a desktop session reach the one daemon', { timeout: 60_000 }, async () => {
        await until(() => liveState(at.root, 'desktop') === 'connected', 'the desktop host is connected', () => at.log());
        const socket = join(at.root, 'hooks', 'hooks.sock');
        assert.equal(await hook(socket, { session_id: SESSION, hook_event_name: 'SessionStart', cwd: '/work' }), 200);
        assert.equal(await hook(socket, { session_id: SESSION, hook_event_name: 'Stop', cwd: '/work' }), 200);
        await until(() => new RegExp(`recap ${DESKTOP_ONE}: written in `).test(at.log()), 'a recap for the desktop tab', () => at.log());
        await until(() => rows(at.rootFile, "SELECT run.id FROM run JOIN chapter ON chapter.id = run.chapter_id WHERE chapter.tab_id = ? AND run.cause <> 'imported'", DESKTOP_ONE).length > 0, 'a run row for the desktop tab', () => at.log());
        assert.equal(existsSync(join(at.desktop, 'hooks', 'hooks.sock')), false);
    });

    test("the mod's stop leaves the column serving", { timeout: 60_000 }, async () => {
        const closes = at.columns.requests('pane.close').length;
        const ran = await at.desktopCommand('stop');
        assert.equal(ran.code, 0, ran.stderr);
        assert.match(ran.stdout, new RegExp(en.cli.hosts.offDesktopOnly(daemon as never).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
        assert.ok(existsSync(join(at.desktop, 'disabled')));
        await until(() => liveState(at.root, 'desktop') === 'off', 'the desktop host is off', () => readText(join(at.root, 'hosts.live.json')));
        assert.equal(lockPid(at.root), daemon);
        assert.ok(at.alive(daemon));
        assert.equal(liveState(at.root, 'terminal'), 'connected');
        assert.equal(at.columns.requests('pane.close').length, closes);
        assert.ok(existsSync(join(at.desktop, 'gui', 'api.json')));
    });

    test("the plugin's stop leaves the GUI serving", { timeout: 60_000 }, async () => {
        const back = await at.desktopCommand('start');
        assert.equal(back.code, 0, back.stderr);
        await until(() => liveState(at.root, 'desktop') === 'connected', 'the desktop host is back', () => at.log());
        assert.equal(lockPid(at.root), daemon);
        const ran = await at.columns.world.command('stop');
        assert.equal(ran.code, 0, ran.stderr);
        await until(() => liveState(at.root, 'terminal') === 'off', 'the terminal host is off', () => at.log());
        assert.ok(at.columns.requests('pane.close').length > 0);
        assert.equal(lockPid(at.root), daemon);
        const was = statSync(join(at.desktop, 'gui', 'index.json')).mtimeMs;
        const socket = join(at.root, 'hooks', 'hooks.sock');
        assert.equal(await hook(socket, { session_id: SESSION, hook_event_name: 'Stop', cwd: '/work' }), 200);
        await until(() => statSync(join(at.desktop, 'gui', 'index.json')).mtimeMs > was || readdirSync(join(at.desktop, 'gui')).some((name) => name.startsWith(DESKTOP_ONE) && statSync(join(at.desktop, 'gui', name)).mtimeMs > was), 'the GUI published after a desktop turn', () => at.log());
    });

    test("the plugin's start opens the column again while the GUI keeps serving", { timeout: 60_000 }, async () => {
        at.columns.show(TERMINAL_TAB);
        const opens = at.columns.requests('plugin.pane.open').length;
        const ran = await at.columns.world.command('start');
        assert.equal(ran.code, 0, ran.stderr);
        await until(() => liveState(at.root, 'terminal') === 'connected', 'the terminal host is back', () => at.log());
        await until(() => at.columns.requests('plugin.pane.open').length > opens, 'the column opened again', () => at.log());
        const reopened = at.columns.requests('plugin.pane.open').slice(opens).map((each) => JSON.stringify(each.params));
        assert.ok(reopened.some((params) => params.includes('"TAB_RECAP_TAB":"w1:t1"')), reopened.join('\n'));
        assert.equal(lockPid(at.root), daemon);
        assert.equal(liveState(at.root, 'desktop'), 'connected');
        const again = await at.columns.world.command('stop');
        assert.equal(again.code, 0, again.stderr);
        await until(() => liveState(at.root, 'terminal') === 'off', 'the terminal host is off again', () => at.log());
    });

    test('both switches off makes the daemon exit', { timeout: 60_000 }, async () => {
        assert.ok(existsSync(join(at.root, 'disabled')));
        assert.ok(existsSync(join(at.desktop, 'daemon.beat')));
        writeFileSync(join(at.desktop, 'disabled'), `${Date.now()}\n`);
        await until(() => !at.alive(daemon), 'the daemon exits', () => at.log());
        assert.match(at.log(), new RegExp(`daemon ${daemon} stopped|stopping`));
        assert.equal(existsSync(join(at.root, 'daemon.lock')), false);
        assert.equal(existsSync(join(at.root, 'daemon.pid')), false);
        assert.equal(existsSync(join(at.desktop, 'daemon.pid')), false);
        assert.equal(existsSync(join(at.desktop, 'daemon.beat')), false);
    });

    test('the desktop archive becomes read-only and a later change is reported', { timeout: 60_000 }, async () => {
        assert.equal(modeOf(at.desktopFile), 0o444);
        chmodSync(at.desktopFile, 0o644);
        raw(at.desktopFile, (db) => { db.prepare("INSERT INTO request (id, at, kind, target) VALUES (randomblob(16), 1, 'refresh', 'x')").run(); });
        rmSync(join(at.desktop, 'disabled'), { force: true });
        const cursor = at.log().length;
        const ran = await at.columns.world.command('start');
        assert.equal(ran.code, 0, ran.stderr);
        await until(() => /desktop store changed after merge/.test(at.log().slice(cursor)), 'the change is reported', () => at.log());
        assert.equal(rows(at.rootFile, 'SELECT at FROM merged_store').length, 1);
        assert.equal(modeOf(at.desktopFile), 0o444);
    });
});

describe('a takeover that outlasts 45 s continues on the next ensure', () => {
    let at: SwitchWorld;

    before(async () => {
        at = await switchWorld();
    });

    after(async () => {
        await at.close();
    });

    test('the first ensure gives up in fake time, the next one merges and starts', { timeout: 90_000 }, async () => {
        const fake = await at.fake(at.desktop, { FAKE_STOP_MS: '50000' });
        const untouched = at.copyDump(at.rootFile);
        const kills: string[] = [];
        let clock = Date.now();
        const options: EnsureOptions = {
            root: at.root, line: lineOf(process.execPath, [LAUNCHER]), mode: 'replace', host: 'desktop', env: { ...at.env, TAB_RECAP_STATE: at.root, TAB_RECAP_GUI_DIR: at.desktop }, markerRoots: [at.desktop],
            wedged: 'quiet', makeRoot: true, markers: 'check', messages: en.cli,
        };
        const first = await ensureDaemon({
            ...options,
            deps: { ...at.columns.world.ensureDeps(), now: () => clock, sleep: async (ms) => { clock += ms; await nap(1); }, kill: (pid, signal) => { kills.push(`${pid} ${signal}`); at.signal(pid, signal); }, log: () => undefined },
        });
        assert.equal(first, 'stopping');
        assert.deepEqual(kills, [`${fake.pid} SIGTERM`]);
        assert.equal(readText(join(at.desktop, 'daemon.stopping')).split('\n')[0]?.trim(), String(fake.pid));
        assert.deepEqual(at.copyDump(at.rootFile), untouched);
        assert.deepEqual(rows(at.rootFile, 'SELECT * FROM merged_store'), []);
        fake.kill('SIGKILL');
        await fake.exited;
        const second = await ensureDaemon({ ...options, deps: { ...at.columns.world.ensureDeps(), log: () => undefined } });
        assert.equal(second, 'started');
        assert.equal(existsSync(join(at.desktop, 'daemon.stopping')), false);
        await until(() => rows(at.rootFile, 'SELECT at FROM merged_store').length === 1, 'the next ensure merged', () => at.log());
        await until(() => lockPid(at.root) !== null, 'the daemon holds the lock', () => at.log());
    });
});

describe('a merge conflict leaves both stores as they were and both hosts served', () => {
    let at: SwitchWorld;
    let migrated: Dump;
    let desktopSha = '';
    let desktopMode = 0;
    let rootDaemon = 0;

    before(async () => {
        at = await switchWorld({ migrations: OLD, conflict: true });
        const copy = join(at.root, '..', 'migrated', 'tab-recap.db');
        mkdirSync(dirname(copy), { recursive: true });
        copyFileSync(at.rootFile, copy);
        storeAt(copy).close();
        migrated = at.copyDump(copy);
        desktopSha = shaOf(at.desktopFile);
        desktopMode = modeOf(at.desktopFile);
    });

    after(async () => {
        await at.close();
    });

    test('the first ensure keeps the terminal host and blocks the merge', { timeout: 90_000 }, async () => {
        await at.oldDaemons(2_000);
        const ran = await at.desktopCommand('ensure');
        assert.equal(ran.code, 0, ran.stderr);
        await until(() => /merge aborted: fact /.test(at.log()), 'the merge aborted', () => at.log());
        await at.columns.awaitRequest('plugin.pane.open');
        rootDaemon = lockPid(at.root) ?? 0;
        assert.ok(at.alive(rootDaemon));
        assert.match(readText(join(at.root, 'merge-blocked')), /^fact\n/);
        assert.deepEqual(rows(at.rootFile, 'SELECT * FROM merged_store'), []);
        const now = at.copyDump(at.rootFile);
        assert.deepEqual(sameRows(migrated, now, Object.keys(migrated.tables).filter((name) => !REWRITTEN.has(name) && !CLOSING.has(name) && !READ_WHILE_UP.has(name))), []);
        for (const table of CLOSING) {
            assert.deepEqual(missingRows(migrated, now, table), [], table);
            assert.deepEqual(addedTabs(migrated, now, table).filter((tab) => !TERMINAL_TAB_ID.test(tab)), [], table);
        }
        assert.deepEqual(rows(at.rootFile, 'SELECT id FROM chapter WHERE tab_id IN (?, ?)', DESKTOP_ONE, DESKTOP_TWO), []);
        assert.equal(shaOf(at.desktopFile), desktopSha);
        assert.equal(modeOf(at.desktopFile), desktopMode);
        assert.notEqual(desktopMode, 0o444);
        await until(() => at.columns.requests('notification.show').length > 0, 'one notification', () => at.log());
        assert.equal(at.columns.requests('notification.show').length, 1);
        await until(() => liveState(at.root, 'desktop') === 'blocked', 'the live file shows the desktop blocked', () => readText(join(at.root, 'hosts.live.json')));
    });

    test('the next ensure serves the desktop from its own store', { timeout: 90_000 }, async () => {
        const ran = await at.desktopCommand('ensure');
        assert.equal(ran.code, 0, ran.stderr);
        await until(() => at.daemonsIn(at.desktop).length === 1, 'a desktop-dir daemon runs', () => at.log(at.desktop));
        const own = at.daemonsIn(at.desktop)[0] ?? 0;
        await until(() => pidIn(at.desktop) === own, 'the desktop pidfile names it', () => at.log(at.desktop));
        assert.notEqual(own, rootDaemon);
        await until(() => readText(join(at.desktop, 'gui', 'index.json')).includes(DESKTOP_ONE), 'the GUI lists the desktop tab', () => at.log(at.desktop));
        assert.equal(lockPid(at.root), rootDaemon);
        assert.ok(at.alive(rootDaemon));
        assert.equal(at.log().match(/merge aborted: fact .*; nothing changed/g)?.length, 1);
        assert.equal(upLines(at.log()), 1);
    });

    test('a blocked boot neither retries the merge nor takes over the desktop-dir daemon', { timeout: 90_000 }, async () => {
        const blocked = readText(join(at.root, 'merge-blocked'));
        const own = pidIn(at.desktop) ?? 0;
        assert.equal((await at.columns.world.command('stop')).code, 0);
        await until(() => !at.alive(rootDaemon), 'the root daemon stopped', () => at.log());
        const started = await at.columns.world.command('start');
        assert.equal(started.code, 0, started.stderr);
        await until(() => upLines(at.log()) === 2 && lockPid(at.root) !== null, 'the root daemon booted again', () => at.log());
        rootDaemon = lockPid(at.root) ?? 0;
        await until(() => liveState(at.root, 'desktop') === 'blocked', 'the live file shows the desktop blocked', () => readText(join(at.root, 'hosts.live.json')));
        assert.equal(at.log().match(/merge aborted: fact .*; nothing changed/g)?.length, 1, at.log());
        assert.equal(readText(join(at.root, 'merge-blocked')), blocked);
        assert.deepEqual(rows(at.rootFile, 'SELECT * FROM merged_store'), []);
        assert.ok(at.alive(own));
        assert.equal(pidIn(at.desktop), own);
    });

    test('a merge fallback followed by rollback leaves both stores usable by 3.9.0', { timeout: 90_000 }, async () => {
        assert.ok(readdirSync(join(at.desktop, 'rollback')).some((name) => name.startsWith('tab-recap.db.v20.')));
        const own = pidIn(at.desktop) ?? 0;
        assert.equal((await at.desktopCommand('stop')).code, 0);
        assert.equal((await at.columns.world.command('stop')).code, 0);
        await until(() => !at.alive(own) && !at.alive(rootDaemon), 'both daemons stopped', () => at.log());
        const points = [at.root, at.desktop].map((dir) => join(dir, 'rollback', readdirSync(join(dir, 'rollback')).filter((name) => /^tab-recap\.db\.v20\.\d{8}T\d{6}Z$/.test(name)).toSorted().at(-1) ?? ''));
        const shas = points.map(shaOf);
        const ran = await at.columns.world.command('rollback');
        assert.equal(ran.code, 0, `${ran.stdout}${ran.stderr}`);
        assert.deepEqual([shaOf(at.rootFile), shaOf(at.desktopFile)], shas);
        for (const file of [at.rootFile, at.desktopFile]) {
            const opened = await runScriptInThread(OLD_OPEN, [file], at.env);
            assert.equal(opened.status, 0, opened.stderr);
            assert.equal(opened.stdout.trim(), 'ready ready');
        }
    });
});

describe('removing merge-blocked after the fix runs the switch', () => {
    let at: SwitchWorld;

    before(async () => {
        at = await switchWorld({ migrations: OLD, conflict: true });
    });

    after(async () => {
        await at.close();
    });

    test('the next start merges and leaves one daemon', { timeout: 120_000 }, async () => {
        await at.oldDaemons(500);
        assert.equal((await at.desktopCommand('ensure')).code, 0);
        await until(() => existsSync(join(at.root, 'merge-blocked')), 'the merge is blocked', () => at.log());
        assert.equal((await at.desktopCommand('ensure')).code, 0);
        await until(() => at.daemonsIn(at.desktop).length === 1, 'a desktop-dir daemon runs', () => at.log(at.desktop));
        const own = at.daemonsIn(at.desktop)[0] ?? 0;
        assert.equal((await at.desktopCommand('stop')).code, 0);
        await until(() => !at.alive(own), 'the desktop-dir daemon stopped', () => at.log(at.desktop));
        const shared = sharedFactIds(at.rootFile, at.desktopFile);
        assert.equal(shared.length, 1, `only the planted conflict is a fact id both stores hold: ${shared.join(' ')}`);
        raw(at.desktopFile, (db) => { db.exec('PRAGMA foreign_keys = OFF'); db.prepare('DELETE FROM fact WHERE hex(id) = ?').run(shared[0] ?? ''); });
        rmSync(join(at.root, 'merge-blocked'));
        const ran = await at.desktopCommand('start');
        assert.equal(ran.code, 0, ran.stderr);
        await until(() => rows(at.rootFile, 'SELECT at FROM merged_store').length === 1, 'the merge ran', () => at.log());
        await until(() => modeOf(at.desktopFile) === 0o444, 'the archive is read-only', () => at.log());
        await until(() => at.daemonsIn(at.root).length === 1, 'one root daemon', () => at.log());
        assert.deepEqual(at.daemonsIn(at.desktop), []);
        await nap(WITHIN / 30);
        assert.equal(at.daemonsIn(at.root).length, 1);
    });
});

const silent: NotifierPort = { notify: (): Promise<Notice> => Promise.resolve({ kind: 'shown' }) };

function blockedRoot(): string {
    const root = scratchDir('e2e96-blocked');
    mkdirSync(join(root, 'desktop'));
    writeFileSync(join(root, 'merge-blocked'), 'fact\nconflict\n\n2026-12-05T00:00:00.000Z\n');
    return root;
}

describe('a boot that finds merge-blocked shows it before it decides', () => {
    test('while the file stays, the boot reports blocked after it shows the block', async () => {
        const root = blockedRoot();
        const seen: boolean[] = [];
        const block = await mergeDesktopStore(must(parseDirectory(root)), silent, () => undefined, () => { seen.push(existsSync(join(root, 'merge-blocked'))); });
        assert.equal(block, 'blocked');
        assert.deepEqual(seen, [true], 'the block is shown once, while the file is still there');
        rmSync(root, { recursive: true, force: true });
    });

    test('a removal that lands while the block is shown lets the same boot merge', async () => {
        const root = blockedRoot();
        const block = await mergeDesktopStore(must(parseDirectory(root)), silent, () => undefined, () => { rmSync(join(root, 'merge-blocked')); });
        assert.equal(block, 'open');
        assert.equal(existsSync(join(root, 'merge-blocked')), false);
        rmSync(root, { recursive: true, force: true });
    });
});
