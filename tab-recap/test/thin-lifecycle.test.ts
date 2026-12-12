import { createServer, type ServerResponse } from 'node:http';
import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { instant, must, parseNonEmptyText, parseText, textOf } from '@stateforge-labs/session-ledger';
import { messagesOf } from '#src/daemon/config.ts';
import { en } from '#src/i18n/en.ts';
import type { DaemonApiPort, DaemonView, HostView, SettingView } from '#src/ports/daemon-commands.ts';
import { NO, YES } from '#src/recap/domain/gui-tab-parts.ts';
import { parsePid, type Pid } from '#src/recap/domain/pid.ts';
import { FEATURES, errorJson } from '#src/wire/api/index.ts';
import type { ApiClient, Feature } from '#src/wire/api/index.ts';
import { apiWorld, type ApiWorld } from '#test/support/api-world.ts';
import { connect } from '../bin/api/connect.ts';
import type { Connection } from '../bin/api/connect.ts';
import { NOT_RUNNING, RESTARTING } from '../bin/api/fallback.ts';
import type { FallbackIo, GroupCall } from '../bin/api/fallback.ts';
import { lifecycleRun, lifecycleWorldOf } from '../bin/api/lifecycle.ts';
import type { LifecycleWorld } from '../bin/api/lifecycle.ts';
import { afterHealth, healthAnswers } from '../bin/cli-actions.ts';
import type { HealthClock } from '../bin/cli-actions.ts';
import { STARTING_WAIT_MS } from '../bin/ensure-daemon.ts';

const SELF = must(parsePid(4_194_777));
const CLIENT = '3.21.0';
const SOCKET = '/run/herdr.sock';
const text = (value: string): ReturnType<typeof textOf> => textOf(value);
const AT = instant(1_700_000_000_000);

const host = (over: Partial<HostView> = {}): HostView => ({ id: 'terminal', isOn: YES, state: 'connected', socket: text(SOCKET), daemon: 'serving', text: text('host terminal is connected'), ...over });
const desktop = (over: Partial<HostView> = {}): HostView => host({ id: 'desktop', isOn: NO, state: 'off', socket: null, ...over });
const daemon = (over: Partial<DaemonView> = {}): DaemonView => ({ pid: SELF, plugin: text(CLIENT), startedAt: AT, beatAt: AT, state: 'serving', slots: { hooks: 'on', view: 'on', roll: 'off', timing: 'on', agent: 'off' }, ...over });

interface Run {
    readonly code: number;
    readonly out: string[];
    readonly err: string[];
    readonly legacy: number;
}

interface Rig {
    readonly world: ApiWorld | null;
    readonly pid: Pid;
    readonly changes: { readonly host: string; readonly isOn: unknown; readonly socket: unknown }[];
    readonly calls: string[];
    thin(word: string, cli?: 'terminal' | 'desktop', over?: { readonly plugin?: string; readonly env?: Record<string, string>; readonly state?: string }): Promise<Run>;
}

const open: ApiWorld[] = [];

afterEach(async () => {
    await Promise.all(open.splice(0).map((each) => each.close()));
});

const lifecycleWorld = (env: Record<string, string>, state = '/state'): LifecycleWorld => ({
    env,
    messages: en.cli,
    locale: 'en',
    stateDirectory: state,
    head: () => [text('version 3.21.0')],
    tail: () => [text(`state   ${state}`)],
    languageSource: () => 'system',
});

async function rig(commands: Partial<DaemonApiPort> | null, groups?: readonly (Feature | 'health')[]): Promise<Rig> {
    const changes: Rig['changes'][number][] = [];
    const seeded: Partial<DaemonApiPort> = {
        hosts: () => Promise.resolve({ kind: 'ok', value: [host(), desktop()] }),
        daemon: () => Promise.resolve({ kind: 'ok', value: daemon() }),
        changeHost: (name, change) => { changes.push({ host: name, isOn: change.isOn, socket: change.socket }); return Promise.resolve({ kind: 'ok', value: host({ id: name, daemon: 'serving' }) }); },
        ...commands,
    };
    const world = commands === null ? null : await apiWorld({ commands: seeded, ...(groups === undefined ? {} : { groups }), context: { identity: { pid: SELF, plugin: text(CLIENT), features: [...FEATURES], startedAt: () => AT } } });
    if (world !== null) { open.push(world); }
    const calls: string[] = [];
    const logged = (client: ApiClient): ApiClient => ({
        call: (id, params, options) => { calls.push(id); return client.call(id, params, options); },
        health: () => { calls.push('health'); return client.health(); },
    });
    const connection = async (): Promise<Connection | null> => {
        if (world === null) { return null; }
        const reached = await connect({
            locations: { stateDir: '/none', guiDir: '/gui' },
            exists: () => false,
            read: (path) => (path.endsWith('api.json') ? JSON.stringify({ version: 1, port: world.tcp.port, token: world.tcp.token, pid: 1, startedAt: 1 }) : null),
        });
        return reached === null ? null : { ...reached, client: logged(reached.client) };
    };
    const served: unknown = world === null ? null : (await world.call('tcp', 'GET', '/api/v1/health/')).json();
    const pid = must(parsePid(typeof served === 'object' && served !== null ? Reflect.get(served, 'pid') : SELF));
    return {
        world,
        pid,
        changes,
        calls,
        thin: async (word, cli = 'terminal', over = {}) => {
            const out: string[] = [];
            const err: string[] = [];
            const state = { legacy: 0 };
            const io: FallbackIo & { readonly out: (line: string) => void } = { connect: connection, plugin: () => over.plugin ?? CLIENT, err: (line) => { err.push(line); }, out: (line) => { out.push(line); } };
            const call: GroupCall = { cli, word, argv: [word], io, legacy: () => { state.legacy += 1; return Promise.resolve(5); } };
            const code = await lifecycleRun(() => lifecycleWorld({ HERDR_SOCKET_PATH: SOCKET, HC_SOCKET: '/run/hc.sock', ...over.env }, over.state))(call);
            return { code, out, err, legacy: state.legacy };
        },
    };
}

const running = (pid: Rig['pid']): string => `tab-recap: ${en.cli.daemonRunning(pid)}`;

const setting = (env: string, value: string): SettingView => ({ id: must(parseNonEmptyText(env.toLowerCase())), env: must(parseNonEmptyText(env)), kind: 'text', value: text(value), options: [], labels: null, isOtherAllowed: NO, isLocked: NO, appliesOn: 'now' });

describe('start, stop and toggle through the hosts route', () => {
    test('start with a daemon sends isOn true to the terminal host and prints that the daemon runs', async () => {
        const r = await rig({ hosts: () => Promise.resolve({ kind: 'ok', value: [host({ isOn: NO }), desktop()] }) });
        const done = await r.thin('start');
        assert.deepEqual(done, { code: 0, out: [running(r.pid)], err: [], legacy: 0 });
        assert.deepEqual(r.changes, [{ host: 'terminal', isOn: YES, socket: null }]);
    });

    test('the desktop CLI start addresses the desktop host', async () => {
        const r = await rig({ hosts: () => Promise.resolve({ kind: 'ok', value: [host(), desktop()] }), changeHost: (name, change) => Promise.resolve({ kind: 'ok', value: host({ id: name, isOn: change.isOn ?? NO }) }) });
        const done = await r.thin('start', 'desktop', { env: { HC_SOCKET: '/run/hc.sock' } });
        assert.equal(done.code, 0);
        assert.equal(r.world?.commands.callsOf('changeHost')[0]?.args[0], 'desktop');
    });

    test('start with a daemon on another herdr socket sends the socket with isOn, and the legacy path stays unused', async () => {
        const r = await rig({ hosts: () => Promise.resolve({ kind: 'ok', value: [host({ isOn: NO, socket: text('/run/other.sock') }), desktop()] }) });
        const done = await r.thin('start');
        assert.deepEqual([done.code, done.legacy], [0, 0]);
        assert.deepEqual(r.changes, [{ host: 'terminal', isOn: YES, socket: SOCKET }]);
    });

    test('stop and toggle to off from another herdr socket send isOn false and no socket', async () => {
        const other = { env: { HERDR_SOCKET_PATH: '/run/b.sock' } };
        const r = await rig({ hosts: () => Promise.resolve({ kind: 'ok', value: [host({ socket: text('/run/a.sock') }), desktop()] }) });
        await r.thin('stop', 'terminal', other);
        await r.thin('toggle', 'terminal', other);
        assert.deepEqual(r.changes, [{ host: 'terminal', isOn: NO, socket: null }, { host: 'terminal', isOn: NO, socket: null }]);
    });

    test('stop that leaves the other host serving says the columns are off and the daemon keeps serving', async () => {
        const r = await rig({});
        const done = await r.thin('stop');
        assert.deepEqual(done, { code: 0, out: [`tab-recap: ${en.cli.hosts.offTerminalOnly(r.pid)}`], err: [], legacy: 0 });
        assert.deepEqual(r.changes, [{ host: 'terminal', isOn: NO, socket: null }]);
    });

    test('stop of the desktop host that leaves the terminal serving says herdr-app is off', async () => {
        const r = await rig({ hosts: () => Promise.resolve({ kind: 'ok', value: [host(), desktop({ isOn: YES, state: 'connected' })] }) });
        const done = await r.thin('stop', 'desktop');
        assert.deepEqual(done.out, [`tab-recap: ${en.cli.hosts.offDesktopOnly(r.pid)}`]);
    });

    test('the daemon pid is read before the host change, so the closing line survives a daemon that exits at once', async () => {
        const r = await rig({});
        await r.thin('stop');
        assert.deepEqual(r.calls, ['hosts.list', 'health', 'hosts.update']);
    });

    test('stop of the last host says the daemon is closing', async () => {
        const r = await rig({ changeHost: (name) => Promise.resolve({ kind: 'ok', value: host({ id: name, isOn: NO, daemon: 'stopping' }) }) });
        const done = await r.thin('stop');
        assert.deepEqual(done, { code: 0, out: [`tab-recap: ${en.cli.offClosing(r.pid)}`], err: [], legacy: 0 });
    });

    test('stop while the daemon is already stopping says restarting and writes nothing locally', async () => {
        const r = await rig({ changeHost: () => Promise.resolve({ kind: 'refused', reason: 'daemon-stopping', detail: null }) });
        const done = await r.thin('stop');
        assert.deepEqual(done, { code: 1, out: [], err: [RESTARTING], legacy: 0 });
    });

    test('stop with no daemon writes the switch through the legacy path', async () => {
        const r = await rig(null);
        assert.deepEqual(await r.thin('stop'), { code: 5, out: [], err: [], legacy: 1 });
    });

    test('toggle sends the opposite of what the hosts route reports', async () => {
        const on = await rig({});
        await on.thin('toggle');
        assert.deepEqual(on.changes.map((each) => each.isOn), [NO]);
        const off = await rig({ hosts: () => Promise.resolve({ kind: 'ok', value: [host({ isOn: NO }), desktop()] }) });
        await off.thin('toggle');
        assert.deepEqual(off.changes.map((each) => each.isOn), [YES]);
    });

    test('toggle with no daemon runs the legacy toggle', async () => {
        const r = await rig(null);
        assert.deepEqual(await r.thin('toggle'), { code: 5, out: [], err: [], legacy: 1 });
    });

    test('a daemon that does not serve the host runs the legacy path', async () => {
        const r = await rig({ hosts: () => Promise.resolve({ kind: 'ok', value: [host()] }) });
        assert.equal((await r.thin('start', 'desktop')).legacy, 1);
        assert.deepEqual(r.changes, []);
    });
});

describe('status', () => {
    test('with a daemon it prints the local facts, then the daemon, hosts and settings from the API', async () => {
        const r = await rig({ settings: () => Promise.resolve({ kind: 'ok', value: { settings: [], effectiveLocale: text('en') } }) });
        const done = await r.thin('status');
        assert.equal(done.code, 0);
        assert.equal(done.legacy, 0);
        const lines = (done.out[0] ?? '').split('\n');
        assert.equal(lines[0], 'version 3.21.0');
        assert.ok(lines.includes(en.cli.statusDaemon(SELF, 'absent', must(parseText(CLIENT)))), lines.join('|'));
        assert.ok(lines.includes(en.cli.hosts.status('terminal', 'connected', null)));
        assert.ok(lines.includes(en.cli.hosts.status('desktop', 'off', null)));
        assert.ok(lines.some((line) => line.startsWith('backend') && line.includes('auto')), lines.join('|'));
        assert.ok(lines.some((line) => line.startsWith('language')), lines.join('|'));
        assert.equal(lines.at(-1), 'state   /state');
    });

    test('the backend, its model and the recap language come from the settings the daemon answers', async () => {
        const settings = [setting('TAB_RECAP_BACKEND', 'codex'), setting('TAB_RECAP_MODEL_CODEX', 'gpt-5'), setting('TAB_RECAP_RECAP_LANG', 'es')];
        const r = await rig({ settings: () => Promise.resolve({ kind: 'ok', value: { settings, effectiveLocale: text('en') } }) });
        const lines = ((await r.thin('status')).out[0] ?? '').split('\n');
        assert.ok(lines.includes('backend  codex/gpt-5'), lines.join('|'));
        assert.ok(lines.includes(`${en.cli.statusLanguage} es (${en.cli.statusSources.system})`), lines.join('|'));
    });

    test('a terminal host that is switched off shows in the daemon line', async () => {
        const r = await rig({ hosts: () => Promise.resolve({ kind: 'ok', value: [host({ isOn: NO, state: 'off' }), desktop()] }) });
        const done = await r.thin('status');
        assert.ok((done.out[0] ?? '').includes(en.cli.statusDaemon(SELF, 'present', must(parseText(CLIENT)))));
    });

    test('the desktop CLI prints hosts, the daemon and the state with the tab-recap prefix on the first line only', async () => {
        const r = await rig({});
        const done = await r.thin('status', 'desktop');
        assert.equal(done.code, 0);
        assert.ok((done.out[0] ?? '').startsWith(`tab-recap: ${en.cli.hosts.status('terminal', 'connected', null)}`));
    });

    test('with no daemon the legacy status prints what it can', async () => {
        const r = await rig(null);
        assert.deepEqual(await r.thin('status'), { code: 5, out: [], err: [], legacy: 1 });
    });
});

describe('ensure and startup', () => {
    test('ensure with a daemon that serves this host on this socket does nothing and prints nothing', async () => {
        const r = await rig({});
        assert.deepEqual(await r.thin('ensure'), { code: 0, out: [], err: [], legacy: 0 });
        assert.deepEqual(r.changes, []);
    });

    test('startup says the daemon runs', async () => {
        const r = await rig({});
        assert.deepEqual(await r.thin('startup'), { code: 0, out: [running(r.pid)], err: [], legacy: 0 });
    });

    test('ensure with the host switched off starts nothing', async () => {
        const r = await rig({ hosts: () => Promise.resolve({ kind: 'ok', value: [host({ isOn: NO }), desktop()] }) });
        assert.deepEqual(await r.thin('ensure'), { code: 0, out: [], err: [], legacy: 0 });
    });

    test('ensure never starts a second daemon while one stops: the legacy ensure answers it, and the API sends no host change', async () => {
        const r = await rig({ hosts: () => Promise.resolve({ kind: 'ok', value: [host({ daemon: 'stopping' }), desktop()] }) });
        assert.deepEqual(await r.thin('ensure'), { code: 5, out: [], err: [], legacy: 1 });
        assert.deepEqual(r.changes, []);
    });

    test('ensure with no daemon runs the legacy ensure, which spawns and waits for health', async () => {
        const r = await rig(null);
        assert.deepEqual(await r.thin('ensure'), { code: 5, out: [], err: [], legacy: 1 });
    });

    test('ensure with a daemon on another herdr socket sends only the socket, prints nothing and runs no legacy path', async () => {
        const r = await rig({ hosts: () => Promise.resolve({ kind: 'ok', value: [host({ socket: text('/run/other.sock') }), desktop()] }) });
        assert.deepEqual(await r.thin('ensure'), { code: 0, out: [], err: [], legacy: 0 });
        assert.deepEqual(r.changes, [{ host: 'terminal', isOn: null, socket: SOCKET }]);
    });

    test('a socket change that fails runs the previous path for ensure and startup', async () => {
        const other = host({ socket: text('/run/other.sock') });
        const listed = (): Promise<{ readonly kind: 'ok'; readonly value: HostView[] }> => Promise.resolve({ kind: 'ok', value: [other, desktop()] });
        const failing: Partial<DaemonApiPort> = { hosts: listed, changeHost: () => Promise.reject(new Error('boom')) };
        const stopping: Partial<DaemonApiPort> = { hosts: listed, changeHost: () => Promise.resolve({ kind: 'refused', reason: 'daemon-stopping', detail: null }) };
        for (const commands of [failing, stopping]) {
            const r = await rig(commands);
            for (const word of ['ensure', 'startup']) {
                assert.deepEqual(await r.thin(word), { code: 5, out: [], err: [], legacy: 1 }, word);
            }
        }
    });

    test('startup with a daemon on another herdr socket sends the socket and says the daemon runs', async () => {
        const r = await rig({ hosts: () => Promise.resolve({ kind: 'ok', value: [host({ socket: text('/run/other.sock') }), desktop()] }) });
        assert.deepEqual(await r.thin('startup'), { code: 0, out: [running(r.pid)], err: [], legacy: 0 });
        assert.deepEqual(r.changes.map((each) => each.socket), [SOCKET]);
    });


    test('an older daemon is replaced by the legacy ensure', async () => {
        const r = await rig({});
        assert.equal((await r.thin('ensure', 'terminal', { plugin: '3.22.0' })).legacy, 1);
    });
});

describe('fallback on an older router', () => {
    const olderGroups: readonly (Feature | 'health')[] = ['health', 'tabs'];

    test('a daemon without the hosts and daemon groups runs the legacy path for every lifecycle word', async () => {
        const r = await rig({}, olderGroups);
        for (const word of ['start', 'stop', 'toggle', 'ensure', 'startup', 'status']) {
            assert.equal((await r.thin(word)).legacy, 1, word);
        }
        assert.deepEqual(r.changes, []);
    });

    test('every other refusal is said once with exit 1', async () => {
        const r = await rig({ changeHost: () => Promise.resolve({ kind: 'refused', reason: 'validation', detail: text('say isOn or socket') }) });
        const done = await r.thin('stop');
        assert.equal(done.code, 1);
        assert.equal(done.legacy, 0);
        assert.equal(done.err.length, 1);
    });

    test('NOT_RUNNING stays the line of the words that have no local path', () => {
        assert.equal(NOT_RUNNING, 'tab-recap: 1 — the daemon is not running');
        assert.equal(errorJson('daemon-stopping', 'x').code, 503002);
    });
});

function waiting(): { readonly clock: HealthClock; readonly state: { now: number; polls: number } } {
    const state = { now: 0, polls: 0 };
    return { state, clock: { sleep: (ms) => { state.now += ms; return Promise.resolve(); }, now: () => state.now } };
}

describe('the health wait stops when the new daemon blocks the merge', () => {
    test('a merge-blocked file and a live lock holder count as an answer; either alone does not', async () => {
        const root = mkdtempSync(join(tmpdir(), 'thin-wait-'));
        try {
            const locations = { stateDir: root, guiDir: root };
            assert.equal(await healthAnswers(locations, () => true)(), false);
            writeFileSync(join(root, 'merge-blocked'), 'recaps\nwhy\n');
            assert.equal(await healthAnswers(locations, () => false)(), false);
            assert.equal(await healthAnswers(locations, () => true)(), true);
        } finally { rmSync(root, { recursive: true, force: true }); }
    });
});

describe('ensure waits for health after a spawn', () => {
    test('it polls health until the daemon answers, then returns started', async () => {
        const answers = [false, false, true];
        const { clock, state } = waiting();
        const ensured = await afterHealth('started', () => { state.polls += 1; return Promise.resolve(answers.shift() ?? true); }, clock);
        assert.deepEqual([ensured, state.polls, state.now], ['started', 3, 200]);
    });

    test('it stops waiting after 11 seconds when health never answers, and still reports started', async () => {
        const { clock, state } = waiting();
        assert.equal(await afterHealth('started', () => Promise.resolve(false), clock), 'started');
        assert.ok(state.now >= STARTING_WAIT_MS && state.now < STARTING_WAIT_MS + 200, String(state.now));
    });

    test('a daemon that was already running, stopping or failed is not waited for', async () => {
        const { clock, state } = waiting();
        for (const ensured of ['running', 'stopping', 'failed'] as const) {
            assert.equal(await afterHealth(ensured, () => { state.polls += 1; return Promise.resolve(false); }, clock), ensured);
        }
        assert.deepEqual([state.polls, state.now], [0, 0]);
    });
});

const stopping = (response: ServerResponse): void => { response.writeHead(503, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(errorJson('daemon-stopping', 'stopping'))); };
const hangs = (): void => undefined;
const drops = (response: ServerResponse): void => { response.destroy(); };

const LOCAL_WORDS = ['start', 'stop', 'toggle', 'status', 'ensure', 'startup'];

async function runWord(word: string, reach: () => Promise<Connection | null>): Promise<{ readonly code: number; readonly err: string[]; readonly legacy: number }> {
    const err: string[] = [];
    const state = { legacy: 0 };
    const io: FallbackIo & { readonly out: (line: string) => void } = { connect: reach, plugin: () => CLIENT, err: (line) => { err.push(line); }, out: () => undefined };
    const call: GroupCall = { cli: 'terminal', word, argv: [word], io, legacy: () => { state.legacy += 1; return Promise.resolve(5); } };
    const code = await lifecycleRun(() => lifecycleWorld({ HERDR_SOCKET_PATH: SOCKET, HC_SOCKET: '/run/hc.sock' }))(call);
    return { code, err, legacy: state.legacy };
}

describe('a daemon whose health call fails runs the previous path', () => {
    const folders: string[] = [];

    afterEach(() => {
        for (const folder of folders.splice(0)) { rmSync(folder, { recursive: true, force: true }); }
    });

    async function over(answer: (response: ServerResponse) => void): Promise<{ readonly connect: () => Promise<Connection | null>; readonly stop: () => void }> {
        const folder = mkdtempSync(join(tmpdir(), 'thin-health-'));
        folders.push(folder);
        const sock = join(folder, 'api.sock');
        const server = createServer((_request, response) => { answer(response); });
        await new Promise<void>((resolve) => { server.listen(sock, resolve); });
        const reach = (): Promise<Connection | null> => connect({ locations: { stateDir: folder, guiDir: folder }, exists: (path) => path === sock, read: () => null });
        return { connect: reach, stop: () => { server.closeAllConnections(); server.close(); } };
    }

    for (const [name, answer] of [['times out', hangs], ['drops', drops], ['answers 503 daemon-stopping', stopping]] as const) {
        test(`a health call that ${name} runs the previous path for every word`, async () => {
            const served = await over(answer);
            try {
                for (const word of LOCAL_WORDS) {
                    assert.deepEqual(await runWord(word, served.connect), { code: 5, err: [], legacy: 1 }, word);
                }
            } finally { served.stop(); }
        });
    }
});

describe('desktop status takes its folders from the desktop roots', () => {
    test('TAB_RECAP_STATE set to the desktop folder reads the state, rollback and merge-blocked lines from the root', () => {
        const root = mkdtempSync(join(tmpdir(), 'thin-roots-'));
        try {
            const world = lifecycleWorldOf('desktop', { TAB_RECAP_STATE: join(root, 'desktop') }, { stateDirectory: () => root, configDirectory: () => root }, messagesOf());
            assert.equal(world.stateDirectory, root);
            assert.ok(world.tail().some((line) => line.includes(root) && !line.includes(join(root, 'desktop'))));
        } finally { rmSync(root, { recursive: true, force: true }); }
    });
});

const stopped = (): Partial<DaemonApiPort> => ({ hosts: () => Promise.resolve({ kind: 'ok', value: [host({ isOn: NO, daemon: 'stopping' }), desktop()] }) });

describe('start and toggle on a daemon that is stopping', () => {

    test('start and toggle to on run the previous path, which waits for the stop and starts a daemon', async () => {
        const r = await rig(stopped());
        for (const word of ['start', 'toggle']) {
            assert.deepEqual(await r.thin(word), { code: 5, out: [], err: [], legacy: 1 }, word);
        }
        assert.deepEqual(r.changes, []);
    });
});

describe('ensure and startup when the hosts call fails after health answered', () => {
    test('a hosts call that fails with a server error runs the previous path', async () => {
        const r = await rig({ hosts: () => Promise.reject(new Error('boom')) });
        for (const word of ['ensure', 'startup']) {
            assert.deepEqual(await r.thin(word), { code: 5, out: [], err: [], legacy: 1 }, word);
        }
        assert.deepEqual(r.changes, []);
    });
});

const blocked = (): string => {
    const root = mkdtempSync(join(tmpdir(), 'thin-blocked-'));
    writeFileSync(join(root, 'merge-blocked'), 'recaps\nthe table changed\n');
    return root;
};

const onlyDesktop = (): Partial<DaemonApiPort> => ({ hosts: () => Promise.resolve({ kind: 'ok', value: [desktop({ isOn: YES, state: 'connected' })] }) });

describe('status while the desktop merge is blocked', () => {
    test('the terminal CLI runs the previous path when the daemon serves no terminal host', async () => {
        const root = blocked();
        try {
            const r = await rig(onlyDesktop());
            assert.deepEqual(await r.thin('status', 'terminal', { state: root }), { code: 5, out: [], err: [], legacy: 1 });
        } finally { rmSync(root, { recursive: true, force: true }); }
    });

    test('the desktop CLI prints the merge-blocked line with the table, the reason and the path', async () => {
        const root = blocked();
        try {
            const r = await rig(onlyDesktop());
            const done = await r.thin('status', 'desktop', { state: root });
            assert.equal(done.legacy, 0);
            assert.ok((done.out[0] ?? '').includes(en.cli.hosts.mergeBlocked(text('recaps'), text('the table changed'), text(join(root, 'merge-blocked')))), done.out.join('|'));
        } finally { rmSync(root, { recursive: true, force: true }); }
    });

    test('with the merge blocked and a host that answers, the line shows although no host says blocked', async () => {
        const root = blocked();
        try {
            const r = await rig({});
            const done = await r.thin('status', 'terminal', { state: root });
            assert.ok((done.out[0] ?? '').includes(en.cli.hosts.mergeBlocked(text('recaps'), text('the table changed'), text(join(root, 'merge-blocked')))), done.out.join('|'));
        } finally { rmSync(root, { recursive: true, force: true }); }
    });
});
