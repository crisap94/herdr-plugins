import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Database, type SQLQueryBindings } from 'bun:sqlite';
import { FakeHcCore } from '@stateforge-labs/herdr-sdk/core/test-kit';
import { scratch } from '@stateforge-labs/workplaces-git/testkit';
import type { Migration } from '#src/adapters/db/schema/migration.ts';
import { MIGRATIONS } from '#src/adapters/db/schema/index.ts';
import { DESKTOP_ONE, DESKTOP_SOURCE, desktopFixture, storeAt, terminalFixture } from '#test/unify/prompt-world.ts';
import { dumpOf, type Dump } from '#test/unify/store-dump.ts';
import { columnsWorld, type ColumnsWorld, type TabSpec } from './columns-world.ts';
import type { Ran } from './daemon-world.ts';
import { scriptedModel, type ScriptedModel } from './scripted-model-world.ts';

export const PLUGIN = join(import.meta.dirname, '..', '..', '..');
export const DESKTOP_ENTRY = join(PLUGIN, 'bin', 'tab-recap-desktop.ts');
export const OLD_OPEN = join(PLUGIN, 'test', 'fixtures', 'unify', 'old-open.ts');
const FAKE = join(PLUGIN, 'test', 'fixtures', 'unify', 'daemon', 'launch.mjs');
const FAKE_DESKTOP = join(PLUGIN, 'test', 'fixtures', 'unify', 'daemon', 'launch-desktop.mjs');
export const DESK_PANE = 't19';
export const DESK_PID = 4242;
export const SESSION = /([0-9a-f-]{36})\.jsonl$/.exec(DESKTOP_SOURCE)?.[1] ?? '';
export const WITHIN = 30_000;
const TURNS = readFileSync(join(PLUGIN, 'test', 'fixtures', 'replay-claude.jsonl'), 'utf8').split('\n').filter((line) => line !== '');
export const REWRITTEN = new Set(['tab', 'lane', 'column_state', 'tab_visibility', 'store_meta', 'merged_store', 'request', 'tab_host', 'worktree_status']);

const AREA = { x: 0, y: 0, width: 189, height: 40 };
export const TERMINAL_TAB: TabSpec = { tab: 'w1:t1', area: AREA, panes: [{ id: 'w1:p1', agent: 'claude', tab: 'w1:t1', rect: AREA }], splits: [] };
export const TERMINAL_OPENED: TabSpec = {
    tab: 'w1:t1',
    area: AREA,
    panes: [{ id: 'w1:p1', agent: 'claude', tab: 'w1:t1', rect: { x: 0, y: 0, width: 100, height: 40 } }, { id: 'w1:p9', title: 'tab-recap', label: 'Recap', tab: 'w1:t1', rect: { x: 101, y: 0, width: 88, height: 40 } }],
    splits: [{ direction: 'right', ratio: 0.5, rect: AREA }],
};

export interface Fake {
    readonly child: ChildProcess;
    readonly pid: number;
    readonly exited: Promise<{ readonly code: number | null; readonly signal: NodeJS.Signals | null }>;
}

export interface SwitchOptions {
    readonly migrations?: readonly Migration[];
    readonly conflict?: boolean;
}

export interface SwitchWorld {
    readonly columns: ColumnsWorld;
    readonly core: FakeHcCore;
    readonly model: ScriptedModel;
    readonly root: string;
    readonly desktop: string;
    readonly rootFile: string;
    readonly desktopFile: string;
    readonly env: Readonly<Record<string, string>>;
    fake(root: string, extra: Readonly<Record<string, string>>): Promise<Fake>;
    oldDaemons(stopMs: number): Promise<readonly Fake[]>;
    desktopCommand(...args: readonly string[]): Promise<Ran>;
    copyDump(file: string): Dump;
    log(at?: string): string;
    close(): Promise<void>;
}

export const nap = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

export async function until(ready: () => boolean, what: string, describe: () => string = () => ''): Promise<void> {
    const deadline = Date.now() + WITHIN;
    while (!ready() && Date.now() < deadline) {
        await nap(25);
    }
    assert.ok(ready(), `${what}; ${describe().slice(-1200)}`);
}

export const readText = (path: string): string => {
    try {
        return readFileSync(path, 'utf8');
    } catch {
        return '';
    }
};

export const alive = (pid: number): boolean => {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
};

export const pidIn = (root: string): number | null => {
    const pid = Number(readText(join(root, 'daemon.pid')).trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
};

export const lockPid = (root: string): number | null => {
    const pid = Number(readText(join(root, 'daemon.lock')).split('\n')[0]?.trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
};

export const shaOf = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');

export const modeOf = (path: string): number => statSync(path).mode & 0o777;

export const liveState = (root: string, host: string): unknown => {
    try {
        return Reflect.get(Object(Reflect.get(Object(JSON.parse(readText(join(root, 'hosts.live.json')))), host)), 'state');
    } catch {
        return undefined;
    }
};

export function rows(path: string, statement: string, ...values: readonly SQLQueryBindings[]): readonly Record<string, unknown>[] {
    if (!existsSync(path)) {
        return [];
    }
    const db = new Database(path, { readonly: true });
    try {
        return db.prepare(statement).all(...values).map((row) => Object.assign({}, row));
    } catch {
        return [];
    } finally {
        db.close();
    }
}

export function raw(file: string, statements: (db: Database) => void): void {
    const db = new Database(file);
    try {
        statements(db);
        db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } finally {
        db.close();
    }
    rmSync(`${file}-wal`, { force: true });
    rmSync(`${file}-shm`, { force: true });
}

export const deskAgent = (state = 'working'): Record<string, unknown> => ({
    address: DESK_PANE, state: 'live', cwd: '/work', title: 'desk agent', labels: { 'herdr.tab': DESKTOP_ONE, 'herdr.space': 'desk', where: 'S / 1' },
    foreground: { pid: DESK_PID, cwd: '/work', name: 'claude' }, status: { app: 'claude-code', state },
});

function seedClaude(home: string): void {
    mkdirSync(join(home, '.claude', 'sessions'), { recursive: true });
    writeFileSync(join(home, '.claude', 'sessions', `${DESK_PID}.json`), JSON.stringify({ pid: DESK_PID, sessionId: SESSION }));
    const project = join(home, '.claude', 'projects', '-work');
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, `${SESSION}.jsonl`), TURNS.slice(0, 4).map((line) => `${line}\n`).join(''));
}

function buildStores(rootFile: string, desktopFile: string, options: SwitchOptions): void {
    const migrations = options.migrations ?? MIGRATIONS;
    const terminal = storeAt(rootFile, migrations);
    terminalFixture(terminal);
    terminal.close();
    raw(rootFile, () => undefined);
    const desk = storeAt(desktopFile, migrations);
    desktopFixture(desk);
    desk.close();
    raw(desktopFile, () => undefined);
    if (options.conflict === true) {
        const taken = rows(rootFile, 'SELECT id FROM fact ORDER BY id LIMIT 1')[0]?.['id'];
        assert.ok(taken instanceof Uint8Array);
        raw(desktopFile, (db) => { db.prepare('UPDATE fact SET id = ? WHERE id = (SELECT min(id) FROM fact)').run(taken); });
    }
}

export async function switchWorld(options: SwitchOptions = {}): Promise<SwitchWorld> {
    const core = await FakeHcCore.start();
    core.terminals = [deskAgent()];
    const model = scriptedModel();
    model.answer('default', JSON.stringify({ ops: [] }));
    const columns = await columnsWorld({ HC_SOCKET: core.path, TAB_RECAP_HOOKS: 'on', TAB_RECAP_RUN_PACING: 'turn', TAB_RECAP_CUSTOM_CMD: model.command });
    const world = columns.world;
    const root = world.stateDir;
    const desktop = join(root, 'desktop');
    mkdirSync(desktop, { recursive: true });
    const rootFile = join(root, 'tab-recap.db');
    const desktopFile = join(desktop, 'tab-recap.db');
    buildStores(rootFile, desktopFile, options);
    seedClaude(world.home);
    columns.show(TERMINAL_TAB);
    columns.showWhenOpened(TERMINAL_OPENED);
    const spare = scratch('switch-dumps-');
    const fakes: Fake[] = [];
    const fake = async (at: string, extra: Readonly<Record<string, string>>): Promise<Fake> => {
        const script = at === desktop ? FAKE_DESKTOP : FAKE;
        const child = spawn(process.execPath, [script], { cwd: PLUGIN, env: { ...world.env, FAKE_ROOT: at, ...extra }, stdio: ['ignore', 'pipe', 'inherit'] });
        const exited = new Promise<{ readonly code: number | null; readonly signal: NodeJS.Signals | null }>((resolve) => { child.on('exit', (code, signal) => { resolve({ code, signal }); }); });
        await new Promise<void>((resolve) => { child.stdout.on('data', (chunk: Buffer) => { if (chunk.toString().includes('ready')) { resolve(); } }); });
        const made = { child, pid: child.pid ?? 0, exited };
        fakes.push(made);
        return made;
    };
    const desktopCommand = (...args: readonly string[]): Promise<Ran> => new Promise((resolve) => {
        const child = spawn(process.execPath, [DESKTOP_ENTRY, ...args], { cwd: PLUGIN, env: { ...world.env, TAB_RECAP_STATE: desktop }, stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
        child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
        const timer = setTimeout(() => { child.kill('SIGKILL'); }, 60_000);
        child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    });
    return {
        columns, core, model, root, desktop, rootFile, desktopFile, env: world.env, fake, desktopCommand,
        oldDaemons: async (stopMs) => [await fake(root, { FAKE_STOP_MS: String(stopMs) }), await fake(desktop, { FAKE_STOP_MS: String(stopMs) })],
        copyDump: (file) => {
            const copy = join(spare.root, `dump-${readdirSync(spare.root).length}.db`);
            copyFileSync(file, copy);
            if (existsSync(`${file}-wal`)) {
                copyFileSync(`${file}-wal`, `${copy}-wal`);
            }
            return dumpOf(copy);
        },
        log: (at = root) => readText(join(at, 'daemon.log')),
        close: async () => {
            for (const at of [root, desktop]) {
                const pid = lockPid(at) ?? pidIn(at);
                if (pid !== null && alive(pid) && readText(`/proc/${pid}/cmdline`).includes('launch.mjs')) {
                    process.kill(pid, 'SIGTERM');
                    for (let tries = 0; tries < 400 && alive(pid); tries += 1) {
                        await nap(25);
                    }
                }
            }
            for (const each of fakes) {
                if (alive(each.pid)) {
                    each.child.kill('SIGKILL');
                }
            }
            await columns.close();
            await core.stop();
            model.clean();
            spare.clean();
        },
    };
}
