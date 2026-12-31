import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeFault, FakeHcCore, later } from '@stateforge-labs/herdr-sdk/core/test-kit';
import { v2Problems } from '#test/gui-schema-support.ts';
import { remoteDoc, remoteRow, RECAP_AT } from '#test/support/remote-docs.ts';
import { daemonWorld, type DaemonWorld } from '../support/daemon-world.ts';
import { scriptedModel, type ScriptedModel } from '../support/scripted-model-world.ts';

type Json = Record<string, unknown>;

const MACHINE = 'build-box';
const MIX = 'tb12200000000000000000000000000001';
const REMOTE_ONLY = 'tb12200000000000000000000000000002';
const SESSION = '00000000-0000-4000-8000-0000000001ee';
const SHARED_PID = 4242;
const DEFAULT_DIR = '.local/state/herdr/plugins/tab-recap/desktop/gui';

const labelsOf = (tab: string): Json => ({ 'herdr.tab': tab, 'herdr.space': 'sp1', where: 'S / 1' });
const agent = (address: string, tab: string, state: string): Json => ({
    address, state: 'live', cwd: '/work', title: `title of ${address}`, labels: labelsOf(tab),
    foreground: { pid: SHARED_PID, cwd: '/work', name: 'claude' }, status: { app: 'claude-code', state },
});
const statusOf = (state: string): Json => ({ records: {}, reported: true, status: { app: 'claude-code', state } });

const readJson = (path: string): Json | null => {
    try {
        return JSON.parse(readFileSync(path, 'utf8')) as Json;
    } catch {
        return null;
    }
};

const lanesOf = (doc: Json | null): Json[] => (doc === null ? [] : (doc['lanes'] as Json[]));
const tasksOf = (doc: Json | null): Json[] => (doc === null ? [] : (doc['tasks'] as Json[]));
const warningsOf = (doc: Json | null): string[] => (doc === null ? [] : (doc['warnings'] as string[]));

describe('lanes on other machines', () => {
    let core: FakeHcCore;
    let model: ScriptedModel;
    let world: DaemonWorld;
    let scratch: string;
    const remote = new Map<string, string>();
    const terminals: Json[] = [];
    const gui = (): string => join(scratch, 'g', 'gui');
    const fileOf = (tab: string): Json | null => readJson(join(gui(), `${tab}.json`));
    const indexRow = (tab: string): Json | undefined => ((readJson(join(gui(), 'index.json'))?.['tabs'] ?? []) as Json[]).find((row) => row['tab'] === tab);
    const reads = (): { on: unknown; path: unknown }[] => core.seen.filter((each) => each.method === 'file.read').map((each) => ({ on: each.params['on'], path: each.params['path'] }));
    const readsOf = (name: string): number => reads().filter((each) => each.path === `${DEFAULT_DIR}/${name}`).length;
    const dbRows = (statement: string): Json[] => {
        const db = new Database(join(world.stateDir, 'tab-recap.db'), { readonly: true });
        try {
            return db.prepare(statement).all();
        } finally {
            db.close();
        }
    };

    const publishRemote = (mixAt: number, onlyAt: number): void => {
        const mix = remoteDoc(MIX, 't22', 'Remote mix work', mixAt);
        const only = remoteDoc(REMOTE_ONLY, 't30', 'Remote only work', onlyAt);
        remote.set(`${DEFAULT_DIR}/index.json`, JSON.stringify({ version: 1, tabs: [remoteRow(mix), remoteRow(only)] }));
        remote.set(`${DEFAULT_DIR}/${MIX}.json`, JSON.stringify(mix));
        remote.set(`${DEFAULT_DIR}/${REMOTE_ONLY}.json`, JSON.stringify(only));
    };

    async function until(ready: () => boolean, what: string): Promise<void> {
        const deadline = Date.now() + 20_000;
        while (!ready() && Date.now() < deadline) { await later(25); }
        assert.ok(ready(), `${what}; the log ends: ${world.log().slice(-800)}`);
    }

    before(async () => {
        scratch = mkdtempSync(join(tmpdir(), 'e2e-122-'));
        core = await FakeHcCore.start();
        terminals.push(agent('t1', MIX, 'idle'), agent(`${MACHINE}/t22`, MIX, 'working'), agent(`${MACHINE}/t30`, REMOTE_ONLY, 'idle'));
        core.terminals = terminals;
        core.on('file.read', (params) => {
            if (params['on'] !== MACHINE) { throw new FakeFault(-32000, 'not_found', 'no such machine'); }
            const text = remote.get(String(params['path']));
            if (text === undefined) { throw new FakeFault(-32000, 'not_found', 'no such file'); }
            return { first: 1, last: 1, lines: 1, text };
        });
        publishRemote(100, 100);
        model = scriptedModel();
        model.answer('default', JSON.stringify({ ops: [] }));
        world = await daemonWorld({ env: { TAB_RECAP_HOSTS: 'desktop', TAB_RECAP_GUI_DIR: join(scratch, 'g'), HC_SOCKET: core.path, TAB_RECAP_HOOKS: 'off', TAB_RECAP_CUSTOM_CMD: model.command }, paced: true });
        mkdirSync(join(world.home, '.claude', 'sessions'), { recursive: true });
        writeFileSync(join(world.home, '.claude', 'sessions', `${SHARED_PID}.json`), JSON.stringify({ pid: SHARED_PID, sessionId: SESSION }));
        world.daemon();
        await world.awaitLog(/daemon \d+ up, state in \S+/);
        await until(() => lanesOf(fileOf(MIX)).length === 2 && lanesOf(fileOf(REMOTE_ONLY)).length === 1 && tasksOf(fileOf(MIX)).length === 1 && tasksOf(fileOf(REMOTE_ONLY)).length === 1 && readsOf('index.json') >= 1 && readsOf(`${MIX}.json`) >= 1 && readsOf(`${REMOTE_ONLY}.json`) >= 1, 'both tabs were published with their lanes and initial remote reads');
    });

    after(async () => {
        await world.close();
        await core.stop();
        model.clean();
        rmSync(scratch, { recursive: true, force: true });
    });

    test('a remote lane whose pid matches a local Claude session gets no session, no job and no row of its own', { timeout: 30_000 }, async () => {
        assert.deepEqual(dbRows('SELECT pane FROM lane ORDER BY pane').map((row) => row['pane']), ['t1']);
        assert.deepEqual(model.calls(), []);
        core.event('status', `${MACHINE}/t22`, statusOf('idle'));
        core.event('status', `${MACHINE}/t22`, statusOf('working'));
        core.event('status', `${MACHINE}/t22`, statusOf('idle'));
        await later(400);
        assert.deepEqual(model.calls(), []);
        assert.deepEqual(core.seen.filter((each) => ['terminal.read', 'terminal.send', 'terminal.keys', 'terminal.wait'].includes(each.method) && String(each.params['terminal']).startsWith(MACHINE)), []);
        assert.ok(!world.log().includes(`autocompact ${MACHINE}`));
        assert.deepEqual(dbRows('SELECT pane FROM lane ORDER BY pane').map((row) => row['pane']), ['t1']);
    });

    test('every read of a remote file names the machine in on and the default folder in path', () => {
        const all = reads();
        assert.ok(all.length >= 3);
        assert.ok(all.every((each) => each.on === MACHINE), JSON.stringify(all));
        assert.ok(all.every((each) => String(each.path).startsWith(`${DEFAULT_DIR}/`)));
        assert.ok(all.some((each) => each.path === `${DEFAULT_DIR}/index.json`));
        assert.ok(core.seen.filter((each) => each.method === 'file.read').every((each) => each.params['machine'] === undefined));
    });

    test('a tab of only remote lanes shows the remote recap as it is, the lane under its machine prefix and the remote row', () => {
        const doc = fileOf(REMOTE_ONLY);
        assert.deepEqual(v2Problems(doc), []);
        assert.deepEqual(lanesOf(doc).map((lane) => [lane['pane'], lane['machine'], lane['status']]), [[`${MACHINE}/t30`, MACHINE, 'idle']]);
        assert.deepEqual(tasksOf(doc).map((task) => [task['id'], task['name']]), [['t1', 'Remote only work']]);
        assert.equal(doc?.['name'], 'Remote only work');
        const row = indexRow(REMOTE_ONLY);
        assert.deepEqual([row?.['headline'], row?.['needs'], row?.['waitingSince']], ['the remote headline', 2, 1234]);
    });

    test('a tab of local and remote lanes lists the local lane first and appends the remote tasks under the machine prefix', () => {
        const doc = fileOf(MIX);
        assert.deepEqual(v2Problems(doc), []);
        assert.deepEqual(lanesOf(doc).map((lane) => [lane['pane'], lane['machine'] ?? null]), [['t1', null], [`${MACHINE}/t22`, MACHINE]]);
        assert.deepEqual(tasksOf(doc).map((task) => task['id']), [`${MACHINE}/t1`]);
        const groups = doc?.['groups'] as { task: string | null; lanes: string[] }[];
        assert.ok(groups.some((group) => group.task === `${MACHINE}/t1` && group.lanes.includes(`${MACHINE}/t22`)));
        assert.notEqual(indexRow(MIX)?.['headline'], 'the remote headline');
        assert.deepEqual(warningsOf(doc), []);
    });

    test('a status event reads the index again and a tab file only when its at changed', { timeout: 30_000 }, async () => {
        const index = readsOf('index.json');
        const mixFile = readsOf(`${MIX}.json`);
        core.event('status', `${MACHINE}/t22`, statusOf('blocked'));
        terminals[1] = agent(`${MACHINE}/t22`, MIX, 'blocked');
        await until(() => readsOf('index.json') > index, 'the status change read the remote index');
        await later(200);
        assert.equal(readsOf(`${MIX}.json`), mixFile, 'the at did not change, so the tab file was not read');
        await until(() => lanesOf(fileOf(MIX)).some((lane) => lane['status'] === 'blocked'), 'the lane shows the status the core reports');
        publishRemote(200, 100);
        core.event('status', `${MACHINE}/t22`, statusOf('working'));
        await until(() => readsOf(`${MIX}.json`) > mixFile, 'the changed at made the tab file be read');
        assert.equal(readsOf(`${REMOTE_ONLY}.json`), 1, 'the other tab kept its first read');
        await until(() => tasksOf(fileOf(MIX)).length === 1 && fileOf(MIX)?.['recapAt'] === RECAP_AT, 'the merged document follows the new read');
    });

    test('the sixty second timer reads the index again while a tab has remote lanes', { timeout: 30_000 }, async () => {
        const asked = readsOf('index.json');
        await world.advance(61_000);
        await until(() => readsOf('index.json') > asked, 'the timer read the remote index');
    });

    test('a machine that cannot be read keeps its last document and adds one warning with the machine and the age', { timeout: 30_000 }, async () => {
        const kept = tasksOf(fileOf(REMOTE_ONLY));
        remote.delete(`${DEFAULT_DIR}/index.json`);
        core.event('status', `${MACHINE}/t30`, statusOf('working'));
        await world.advance(61_000);
        await until(() => warningsOf(fileOf(REMOTE_ONLY)).length === 1, 'the tab says the machine cannot be read');
        const doc = fileOf(REMOTE_ONLY);
        assert.match(warningsOf(doc)[0] ?? '', new RegExp(MACHINE));
        assert.match(warningsOf(doc)[0] ?? '', /ago|min|s\b/);
        assert.deepEqual(tasksOf(doc), kept, 'the last good recap stays and nothing is invented');
        await world.advance(61_000);
        await later(300);
        assert.equal(warningsOf(fileOf(REMOTE_ONLY)).length, 1, 'one warning, not one per failed read');
    });

    test('a document that does not parse is ignored and logged once, and a good one later replaces the last copy', { timeout: 30_000 }, async () => {
        publishRemote(300, 300);
        remote.set(`${DEFAULT_DIR}/${REMOTE_ONLY}.json`, '{"version":2,"tab":');
        await world.advance(61_000);
        await until(() => world.log().includes(`remote ${MACHINE}: tab ${REMOTE_ONLY} not read`), 'the bad document was logged');
        await world.advance(61_000);
        await later(300);
        assert.equal(world.log().split(`remote ${MACHINE}: tab ${REMOTE_ONLY} not read`).length - 1, 1, 'logged once');
        assert.equal(tasksOf(fileOf(REMOTE_ONLY))[0]?.['name'], 'Remote only work');
        publishRemote(400, 400);
        await world.advance(61_000);
        await until(() => warningsOf(fileOf(REMOTE_ONLY)).length === 0, 'the warning is gone once the machine reads again');
    });
});
