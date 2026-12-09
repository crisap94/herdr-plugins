import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { textOf } from '@stateforge-labs/session-ledger';
import { importSessionsCommand, parseImportArguments, type ImportCommandDeps } from '../../../bin/commands/import-sessions.ts';
import type { Host } from '../../../bin/commands/import-pause.ts';
import type { ProcessTable } from '#src/adapters/os/process-table.ts';
import { scratchDir } from '#test/db/support.ts';
import { tabId } from '#test/support/ids.ts';
import { ADOPT_START, PAIR, PAIR_SESSION, laneOfReader, pairFixture, scopeOfSession, sourceIn, storeWithClock } from '#test/unify/adoption-world.ts';

const NOW = ADOPT_START + 7_200_000;
const DAEMON = 4242;
const IMPORTER = 5151;
const DESKTOP_DAEMON = 4343;
const OTHER_IMPORT = 6161;

interface World {
    readonly deps: ImportCommandDeps;
    readonly kills: (readonly [number, string])[];
    readonly restarts: Host[];
    readonly out: string[];
    readonly err: string[];
}

const factsIn = (file: string, scope: string): number => {
    const db = new Database(file, { readonly: true });
    try {
        return Number(db.prepare(`SELECT count(*) AS n FROM fact WHERE tab_id = '${scope}'`).get()?.['n'] ?? 0);
    } finally {
        db.close();
    }
};

describe('the import-sessions command stops the daemon, imports, and starts it again', () => {
    let dir: string;
    let root: string;
    let source: string;

    const worldOf = (stops: 'stops' | 'hangs' | 'throws', others: readonly number[] = [], restartCode = 0): World => {
        const daemons = new Set([DAEMON, DESKTOP_DAEMON]);
        const kills: (readonly [number, string])[] = [];
        const restarts: Host[] = [];
        const out: string[] = [];
        const err: string[] = [];
        const processes: ProcessTable = {
            alive: (pid) => (daemons.has(pid) || pid === IMPORTER || others.includes(pid) ? 'live' : 'dead'),
            command: (pid) => (pid === DAEMON || pid === DESKTOP_DAEMON ? textOf('bun /p/src/daemon/launch.mjs') : null),
        };
        const deps: ImportCommandDeps = {
            root, processes, now: () => NOW, self: IMPORTER,
            kill: (pid, signal) => {
                kills.push([pid, signal]);
                if (stops !== 'hangs') {
                    daemons.delete(pid);
                }
                if (stops === 'throws') {
                    throw new Error('kill failed');
                }
            },
            sleep: () => Promise.resolve(),
            restart: (host) => {
                restarts.push(host);
                return restartCode === -1 ? Promise.reject(new Error('launcher failed')) : restartCode;
            },
            say: (line) => { out.push(line); }, out: (line) => { out.push(line); }, err: (line) => { err.push(line); },
        };
        return { deps, kills, restarts, out, err };
    };

    beforeEach(() => {
        dir = scratchDir('e2e-143');
        root = join(dir, 'root');
        mkdirSync(join(root, 'desktop'), { recursive: true });
        source = join(dir, 'laptop.db');
        const laptop = storeWithClock(source, NOW);
        pairFixture(laptop, sourceIn('/home/olduser/.claude/projects', PAIR_SESSION));
        laptop.scopes.enable();
        laptop.scopes.attach(tabId(PAIR.desk.tab), [laneOfReader(PAIR.desk, PAIR_SESSION)]);
        laptop.checkpoint();
        laptop.close();
        const here = storeWithClock(join(root, 'tab-recap.db'), NOW);
        here.checkpoint();
        here.close();
        writeFileSync(join(root, 'daemon.pid'), `${DAEMON}\n`);
        writeFileSync(join(root, 'hosts.live.json'), `${JSON.stringify({ pid: DAEMON, desktop: { socket: '/run/s.sock', state: 'connected', at: NOW } })}\n`);
    });

    afterEach(() => {
        rmSync(dir, { recursive: true, force: true });
    });

    const argv = (...more: string[]): readonly string[] => [source, '--sessions', PAIR_SESSION, '--rewrite-home', '/home/olduser=/home/newuser', ...more];

    test('a write stops the running daemon, imports, restores the switches and starts the connected host again', async () => {
        const world = worldOf('stops');
        const code = await importSessionsCommand(argv(), world.deps);
        assert.equal(code, 0, world.err.join('\n'));
        assert.deepEqual(world.kills, [[DAEMON, 'SIGTERM']]);
        assert.equal(readFileSync(join(root, 'daemon.stopping'), 'utf8').trim(), String(DAEMON));
        assert.ok(factsIn(join(root, 'tab-recap.db'), scopeOfSession(PAIR_SESSION)) > 0);
        assert.equal(existsSync(join(root, 'disabled')), false, 'the terminal switch is as it was');
        assert.equal(existsSync(join(root, 'desktop', 'disabled')), false, 'the desktop switch is as it was');
        assert.deepEqual(world.restarts, ['desktop']);
        assert.ok(world.out.some((line) => line.includes('scoped sessions copied: ' + PAIR_SESSION)), world.out.join('\n'));
    });

    test('a switch that was off stays off and its host is not started', async () => {
        writeFileSync(join(root, 'desktop', 'disabled'), '');
        const world = worldOf('stops');
        assert.equal(await importSessionsCommand(argv(), world.deps), 0, world.err.join('\n'));
        assert.equal(existsSync(join(root, 'desktop', 'disabled')), true);
        assert.deepEqual(world.restarts, []);
    });

    test('a daemon that does not stop means nothing is imported and the switches come back', async () => {
        const world = worldOf('hangs');
        assert.equal(await importSessionsCommand(argv(), world.deps), 1);
        assert.equal(factsIn(join(root, 'tab-recap.db'), scopeOfSession(PAIR_SESSION)), 0);
        assert.equal(existsSync(join(root, 'disabled')), false);
        assert.equal(existsSync(join(root, 'desktop', 'disabled')), false);
        assert.ok(world.err.some((line) => line.includes('did not stop')));
    });

    test('another import holding the store means this one touches nothing', async () => {
        mkdirSync(join(root, 'import'), { recursive: true });
        writeFileSync(join(root, 'import', 'daemon.lock'), `${OTHER_IMPORT}\n\n${NOW}\n`);
        const world = worldOf('stops', [OTHER_IMPORT]);
        assert.equal(await importSessionsCommand(argv(), world.deps), 1);
        assert.deepEqual(world.kills, []);
        assert.equal(factsIn(join(root, 'tab-recap.db'), scopeOfSession(PAIR_SESSION)), 0);
        assert.equal(existsSync(join(root, 'disabled')), false);
        assert.ok(world.err.some((line) => line.includes('another import')), world.err.join('\n'));
        assert.equal(existsSync(join(root, 'import', 'daemon.lock')), true, 'the other import keeps its lock');
    });

    test('a lock left by an import that died is taken over', async () => {
        mkdirSync(join(root, 'import'), { recursive: true });
        writeFileSync(join(root, 'import', 'daemon.lock'), `${OTHER_IMPORT}\n\n${NOW}\n`);
        const world = worldOf('stops');
        assert.equal(await importSessionsCommand(argv(), world.deps), 0, world.err.join('\n'));
        assert.ok(factsIn(join(root, 'tab-recap.db'), scopeOfSession(PAIR_SESSION)) > 0);
        assert.equal(existsSync(join(root, 'import', 'daemon.lock')), false);
    });

    test('the import holds the store lock while it writes and lets it go after', async () => {
        const world = worldOf('stops');
        assert.equal(await importSessionsCommand(argv(), world.deps), 0, world.err.join('\n'));
        assert.equal(existsSync(join(root, 'daemon.lock')), false);
        assert.equal(existsSync(join(root, 'import', 'daemon.lock')), false);
    });

    test('a failing stop puts the switches back and still imports once the daemon is gone', async () => {
        const world = worldOf('throws');
        assert.equal(await importSessionsCommand(argv(), world.deps), 0, world.err.join('\n'));
        assert.equal(existsSync(join(root, 'disabled')), false);
        assert.equal(existsSync(join(root, 'import', 'daemon.lock')), false);
        assert.ok(world.out.some((line) => line.includes('already gone')));
    });

    test('a daemon that does not start again makes the command fail after the import', async () => {
        const world = worldOf('stops', [], 1);
        assert.equal(await importSessionsCommand(argv(), world.deps), 1);
        assert.ok(factsIn(join(root, 'tab-recap.db'), scopeOfSession(PAIR_SESSION)) > 0);
        assert.ok(world.err.some((line) => line.includes('did not start again')), world.err.join('\n'));
    });

    test('a restart that rejects counts as a host that did not start again', async () => {
        const world = worldOf('stops', [], -1);
        assert.equal(await importSessionsCommand(argv(), world.deps), 1);
        assert.ok(world.err.some((line) => line.includes('did not start again')), world.err.join('\n'));
        assert.equal(existsSync(join(root, 'import', 'daemon.lock')), false);
    });

    test('a terminal and a desktop daemon both running are both stopped before the import', async () => {
        writeFileSync(join(root, 'desktop', 'daemon.pid'), `${DESKTOP_DAEMON}\n`);
        const world = worldOf('stops');
        assert.equal(await importSessionsCommand(argv(), world.deps), 0, world.err.join('\n'));
        assert.deepEqual(world.kills, [[DAEMON, 'SIGTERM'], [DESKTOP_DAEMON, 'SIGTERM']]);
        assert.ok(factsIn(join(root, 'tab-recap.db'), scopeOfSession(PAIR_SESSION)) > 0);
    });

    test('a dry run leaves the daemon running and writes nothing', async () => {
        const world = worldOf('stops');
        assert.equal(await importSessionsCommand(argv('--dry-run'), world.deps), 0, world.err.join('\n'));
        assert.deepEqual(world.kills, []);
        assert.deepEqual(world.restarts, []);
        assert.equal(factsIn(join(root, 'tab-recap.db'), scopeOfSession(PAIR_SESSION)), 0);
        assert.ok(world.out.some((line) => line.includes('dry run')));
    });

    test('bad arguments answer with the usage and touch nothing', async () => {
        assert.equal(typeof parseImportArguments([source]), 'string');
        assert.equal(typeof parseImportArguments([source, '--sessions', PAIR_SESSION, '--tab-notes', 'newest']), 'string');
        assert.equal(typeof parseImportArguments([source, '--sessions', PAIR_SESSION, '--rewrite-home', '/a']), 'string');
        assert.equal(typeof parseImportArguments([source, '--sessions']), 'string');
        assert.equal(typeof parseImportArguments([source, '--sessions', PAIR_SESSION, '--rewrite-home', 'home/a=/home/b']), 'string');
        assert.equal(typeof parseImportArguments([source, '--sessions', PAIR_SESSION, '--rewrite-home', '/=/home/b']), 'string');
        const slashed = parseImportArguments([source, '--sessions', PAIR_SESSION, '--rewrite-home', '/home/olduser/=/home/newuser//']);
        assert.deepEqual(typeof slashed === 'string' ? slashed : slashed.rewrite, { from: '/home/olduser', to: '/home/newuser' });
        assert.equal(typeof parseImportArguments([source, '--sessions', PAIR_SESSION, '--no-such-option']), 'string');
        const world = worldOf('stops');
        assert.equal(await importSessionsCommand([source], world.deps), 2);
        assert.deepEqual(world.kills, []);
    });

    test('sessions can come from a file, one id per line', () => {
        const list = join(dir, 'ids.txt');
        writeFileSync(list, `${PAIR_SESSION}\n\n`);
        const parsed = parseImportArguments([source, '--sessions', `@${list}`]);
        assert.ok(typeof parsed !== 'string');
        assert.deepEqual(typeof parsed === 'string' ? [] : parsed.sessions, [PAIR_SESSION]);
    });

    test('a missing ids file is an argument error, before the daemon is touched', async () => {
        const missing = `@${join(dir, 'no-such-ids.txt')}`;
        const parsed = parseImportArguments([source, '--sessions', missing]);
        assert.ok(typeof parsed === 'string' && parsed.includes('cannot read the session ids'));
        const world = worldOf('stops');
        assert.equal(await importSessionsCommand([source, '--sessions', missing], world.deps), 2);
        assert.deepEqual(world.kills, []);
    });
});
