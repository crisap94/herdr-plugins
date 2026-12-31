import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, test } from 'node:test';
import { instant, must, parseDirectory, parseText, textOf, unknown, duration, type Directory } from '@stateforge-labs/session-ledger';
import { readHostSockets, readLiveHosts, writeLiveHosts } from '#src/adapters/os/hosts-file.ts';
import { stopAskOf } from '#src/adapters/os/stop-request.ts';
import type { CommandDeps } from '#src/daemon/commands/deps.ts';
import { daemonCommands } from '#src/daemon/commands/index.ts';
import { useOsCalls } from '#src/daemon/shutdown.ts';
import type { DaemonCore, Wired } from '#src/daemon/wired.ts';
import type { DaemonApiPort, DaemonView, HostView } from '#src/ports/daemon-commands.ts';
import { NO, YES } from '#src/recap/domain/gui-tab-parts.ts';
import { parsePid, type Pid } from '#src/recap/domain/pid.ts';
import { apiWorld, type Listener } from '#test/support/api-world.ts';
import { overlay } from '#test/support/env-overlay.ts';
import { daemonWorld } from './e2e/support/daemon-world.ts';

const SELF = must(parsePid(4_194_777));
const AT = instant(1_700_000_000_000);
const LISTENERS: readonly Listener[] = ['tcp', 'socket'];
const NOTHING = (): void => undefined;
const text = (value: string): ReturnType<typeof textOf> => textOf(value);

const field = (value: unknown, key: string): unknown => (typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined);

const hostView = (over: Partial<HostView> = {}): HostView => ({ id: 'terminal', isOn: YES, state: 'connected', socket: text('/run/herdr.sock'), daemon: 'serving', text: text('host terminal is connected'), ...over });

const daemonView = (over: Partial<DaemonView> = {}): DaemonView => ({ pid: SELF, plugin: text('3.21.0'), startedAt: AT, beatAt: AT, state: 'serving', slots: { hooks: 'on', view: 'on', roll: 'off', timing: 'on', agent: 'off' }, ...over });

const stopping = (): Promise<{ kind: 'refused'; reason: 'daemon-stopping'; detail: null }> => Promise.resolve({ kind: 'refused', reason: 'daemon-stopping', detail: null });

describe('the daemon and hosts routes', () => {
    for (const listener of LISTENERS) {
        test(`on ${listener}: daemon.get, daemon.restart, hosts.list and hosts.get answer their shapes`, async () => {
            const world = await apiWorld({ commands: { daemon: () => Promise.resolve({ kind: 'ok', value: daemonView() }), restart: () => Promise.resolve({ kind: 'ok', value: daemonView({ state: 'stopping' }) }), hosts: () => Promise.resolve({ kind: 'ok', value: [hostView(), hostView({ id: 'desktop', isOn: NO, state: 'off', socket: null })] }) } });
            try {
                const got = await world.call(listener, 'GET', '/api/v1/daemon/');
                assert.equal(got.status, 200);
                assert.deepEqual(got.json(), { pid: SELF, plugin: '3.21.0', startedAt: AT, beatAt: AT, state: 'serving', slots: { hooks: 'on', view: 'on', roll: 'off', timing: 'on', agent: 'off' } });
                const restarted = await world.call(listener, 'POST', '/api/v1/daemon/_/restart/');
                assert.equal(restarted.status, 202);
                assert.equal(field(restarted.json(), 'state'), 'stopping');
                const listed = await world.call(listener, 'GET', '/api/v1/hosts/');
                assert.equal(listed.status, 200);
                assert.deepEqual((field(listed.json(), 'results') as readonly unknown[]).map((each) => [field(each, 'id'), field(each, 'url'), field(each, 'isOn')]), [['terminal', '/api/v1/hosts/terminal/', true], ['desktop', '/api/v1/hosts/desktop/', false]]);
                const one = await world.call(listener, 'GET', '/api/v1/hosts/desktop/');
                assert.equal(one.status, 200);
                assert.deepEqual([field(one.json(), 'id'), field(one.json(), 'state'), field(one.json(), 'socket'), field(one.json(), 'daemon')], ['desktop', 'off', null, 'serving']);
            } finally { await world.close(); }
        });

        test(`on ${listener}: an unknown host is 404007 on get and on patch`, async () => {
            const world = await apiWorld();
            try {
                for (const [method, body] of [['GET', undefined], ['PATCH', { isOn: false }]] as const) {
                    const reply = await world.call(listener, method, '/api/v1/hosts/phone/', body === undefined ? {} : { body });
                    assert.equal(reply.status, 404);
                    assert.equal(field(reply.json(), 'code'), 404007);
                    assert.equal(field(reply.json(), 'error'), 'unknown-host');
                }
                assert.deepEqual(world.commands.callsOf('changeHost'), []);
            } finally { await world.close(); }
        });

        test(`on ${listener}: hosts.update passes isOn and socket to the command and answers the host`, async () => {
            const world = await apiWorld({ commands: { changeHost: (host, change) => Promise.resolve({ kind: 'ok', value: hostView({ id: host, isOn: change.isOn ?? YES, daemon: change.isOn === NO ? 'stopping' : 'serving' }) }) } });
            try {
                const stopped = await world.call(listener, 'PATCH', '/api/v1/hosts/terminal/', { body: { isOn: false } });
                assert.equal(stopped.status, 200);
                assert.deepEqual([field(stopped.json(), 'isOn'), field(stopped.json(), 'daemon')], [false, 'stopping']);
                const moved = await world.call(listener, 'PATCH', '/api/v1/hosts/desktop/', { body: { socket: '/run/hc.sock' } });
                assert.equal(moved.status, 200);
                assert.deepEqual(world.commands.callsOf('changeHost').map((call) => call.args), [['terminal', { isOn: NO, socket: null }], ['desktop', { isOn: null, socket: '/run/hc.sock' }]]);
            } finally { await world.close(); }
        });

        test(`on ${listener}: a body that is not a host change is 400001 and no command runs`, async () => {
            const world = await apiWorld();
            try {
                const reply = await world.call(listener, 'PATCH', '/api/v1/hosts/terminal/', { body: { isOn: 'yes' } });
                assert.equal(reply.status, 400);
                assert.equal(field(reply.json(), 'code'), 400001);
                assert.deepEqual(world.commands.callsOf('changeHost'), []);
            } finally { await world.close(); }
        });

        test(`on ${listener}: a stopping daemon answers 503002 to a change and to a restart, a refused change 400001, a lost command 503001`, async () => {
            const world = await apiWorld({ commands: { changeHost: stopping, restart: stopping, daemon: () => Promise.resolve(unknown({ why: 'timeout', after: duration(5) })) } });
            try {
                const change = await world.call(listener, 'PATCH', '/api/v1/hosts/terminal/', { body: { isOn: true } });
                assert.deepEqual([change.status, field(change.json(), 'code')], [503, 503002]);
                const restart = await world.call(listener, 'POST', '/api/v1/daemon/_/restart/');
                assert.deepEqual([restart.status, field(restart.json(), 'code')], [503, 503002]);
                const lost = await world.call(listener, 'GET', '/api/v1/daemon/');
                assert.deepEqual([lost.status, field(lost.json(), 'code')], [503, 503001]);
                world.commands.answer('changeHost', () => Promise.resolve({ kind: 'refused', reason: 'validation', detail: text('say isOn or socket') }));
                const bare = await world.call(listener, 'PATCH', '/api/v1/hosts/terminal/', { body: {} });
                assert.deepEqual([bare.status, field(bare.json(), 'code')], [400, 400001]);
            } finally { await world.close(); }
        });
    }

    test('health features lists daemon and hosts', async () => {
        const world = await apiWorld();
        try {
            const features = field((await world.call('tcp', 'GET', '/api/v1/health/', { token: null })).json(), 'features') as readonly string[];
            assert.ok(features.includes('daemon') && features.includes('hosts'), features.join(','));
        } finally { await world.close(); }
    });
});

interface Rig {
    readonly port: DaemonApiPort;
    readonly dir: Directory;
    readonly calls: string[];
    readonly timers: (() => void)[];
    readonly spawned: string[][];
    readonly terminated: Pid[];
    readonly lines: string[];
    readonly flags: { spawnFails: boolean; askedAtSpawn: string; readonly unserved: string[]; readonly sockets: Record<string, string> };
}

function rigOf(): Rig {
    const dir = must(parseDirectory(mkdtempSync(join(tmpdir(), 'cmd-hosts-'))));
    const calls: string[] = [];
    const timers: (() => void)[] = [];
    const spawned: string[][] = [];
    const terminated: Pid[] = [];
    const lines: string[] = [];
    const flags = { spawnFails: false, askedAtSpawn: '', unserved: [] as string[], sockets: {} as Record<string, string> };
    useOsCalls({
        spawn: (line, _options, failed): void => { if (flags.spawnFails) { failed(new Error('no sh')); throw new Error('no sh'); } flags.askedAtSpawn = stopAskOf(dir, SELF); spawned.push([line.command, ...line.args]); },
        terminate: (pid): void => { terminated.push(pid); },
    });
    const wanted = (): readonly ('terminal' | 'desktop')[] => [...(existsSync(join(dir, 'disabled')) ? [] : ['terminal' as const]), ...(existsSync(join(dir, 'desktop', 'disabled')) ? [] : ['desktop' as const])];
    const wired = {
        storeHost: 'terminal',
        wanted,
        hosts: {
            names: (): readonly string[] => ['terminal', 'desktop'],
            states: (): ReadonlyMap<string, string> => new Map(wanted().filter((name) => !flags.unserved.includes(name)).map((name) => [name, 'connected'])),
            socketOf: (host: string): string | undefined => flags.sockets[host],
            follow: (next: readonly string[]): void => { calls.push(`follow ${next.join(',')}`); },
            retarget: (host: string, path: string): Promise<void> => { calls.push(`retarget ${host} ${path}`); return Promise.resolve(); },
        },
    } as unknown as Wired;
    const daemon = {
        log: (line: string): void => { lines.push(line); },
        deps: { self: SELF, startedAt: AT, sockets: () => ({ terminal: null, desktop: null }), timers: { sleep: (): Promise<void> => Promise.resolve(), after: (_wait: unknown, fire: () => void): (() => void) => { timers.push(fire); return NOTHING; } }, config: { stateDirectory: (): Directory => dir, settingReader: () => (): undefined => undefined } },
    } as unknown as DaemonCore;
    const deps: CommandDeps = { wired: () => wired, daemon, bus: { publish: () => undefined } as never, newId: () => must(parseText('id')) as never, now: () => AT, log: (line) => { lines.push(line); } };
    return { port: daemonCommands(deps), dir, calls, timers, spawned, terminated, lines, flags };
}

type ValueOf<A> = A extends { readonly kind: 'ok'; readonly value: infer V } ? V : never;

const valueOf = <A extends { readonly kind: string }>(answered: A): ValueOf<A> => {
    if (answered.kind !== 'ok') { throw new Error(`the command answered ${answered.kind}`); }
    return Reflect.get(answered, 'value') as ValueOf<A>;
};

describe('the daemon and hosts commands', () => {
    let restore = NOTHING;
    const isolate = (): void => {
        const scratch = mkdtempSync(join(tmpdir(), 'cmd-hosts-env-'));
        restore = overlay({ HOME: scratch, XDG_CONFIG_HOME: join(scratch, 'xdg'), HERDR_CONFIG_PATH: join(scratch, 'herdr.toml'), HERDR_SOCKET_PATH: join(scratch, 'none.sock'), HERDR_SOCKET: join(scratch, 'none.sock') });
    };
    afterEach((): void => { useOsCalls(null); restore(); restore = NOTHING; });

    test('daemon reads its pid, slots and state; hosts lists both hosts with their switch and state', async () => {
        isolate();
        const rig = rigOf();
        const view = valueOf(await rig.port.daemon());
        assert.deepEqual([view.pid, view.state, view.slots.roll], [SELF, 'serving', 'on']);
        const hosts = valueOf(await rig.port.hosts());
        assert.deepEqual(hosts.map((each) => [each.id, each.isOn, each.state, each.daemon]), [['terminal', YES, 'connected', 'serving'], ['desktop', YES, 'connected', 'serving']]);
        mkdirSync(join(rig.dir, 'desktop'), { recursive: true });
        writeFileSync(join(rig.dir, 'desktop', 'disabled'), '1\n');
        assert.deepEqual(valueOf(await rig.port.hosts()).map((each) => [each.id, each.isOn, each.state]), [['terminal', YES, 'connected'], ['desktop', NO, 'off']]);
    });

    test('stopping one host writes its switch, follows the other and answers serving, with no stop marker', async () => {
        isolate();
        const rig = rigOf();
        const answered = valueOf(await rig.port.changeHost('terminal', { isOn: NO, socket: null }));
        assert.deepEqual([answered.id, answered.isOn, answered.daemon], ['terminal', NO, 'serving']);
        assert.equal(existsSync(join(rig.dir, 'disabled')), true);
        assert.deepEqual(rig.calls, ['follow desktop']);
        assert.equal(stopAskOf(rig.dir, SELF), 'unasked');
        assert.equal(existsSync(join(rig.dir, 'daemon.stopping')), false);
    });

    test('stopping the terminal host of an install whose desktop host never connected stops the daemon, as tab-recap stop does', async () => {
        isolate();
        const rig = rigOf();
        rig.flags.unserved.push('desktop');
        const answered = valueOf(await rig.port.changeHost('terminal', { isOn: NO, socket: null }));
        assert.deepEqual([answered.isOn, answered.daemon], [NO, 'stopping']);
        assert.equal(stopAskOf(rig.dir, SELF), 'asked');
        assert.deepEqual(rig.terminated, []);
        rig.timers.forEach((fire) => { fire(); });
        assert.deepEqual(rig.terminated, [SELF]);
    });

    test('switching a host on never stops the daemon, even when no other host is connected', async () => {
        isolate();
        const rig = rigOf();
        rig.flags.unserved.push('desktop', 'terminal');
        writeFileSync(join(rig.dir, 'disabled'), '1\n');
        const answered = valueOf(await rig.port.changeHost('terminal', { isOn: YES, socket: null }));
        assert.equal(answered.daemon, 'serving');
        assert.equal(stopAskOf(rig.dir, SELF), 'unasked');
        assert.deepEqual(rig.timers, []);
    });

    test('a socket the host already uses changes nothing: no retarget, no file, no environment', async () => {
        isolate();
        const rig = rigOf();
        rig.flags.sockets['terminal'] = '/run/user/1/herdr.sock';
        rig.flags.sockets['desktop'] = '/run/user/1/hc.sock';
        const before = process.env['HERDR_SOCKET_PATH'];
        for (const [host, socket] of [['terminal', '/run/user/1/herdr.sock'], ['desktop', '/run/user/1/hc.sock']] as const) {
            assert.equal((await rig.port.changeHost(host, { isOn: null, socket: text(socket) })).kind, 'ok');
        }
        assert.deepEqual(rig.calls, []);
        assert.deepEqual(readHostSockets(rig.dir), {});
        assert.equal(process.env['HERDR_SOCKET_PATH'], before);
    });

    test('a new socket for the terminal host is the socket of the default herdr client too', async () => {
        isolate();
        const rig = rigOf();
        await rig.port.changeHost('terminal', { isOn: null, socket: text('/run/user/1/herdr.sock') });
        assert.equal(process.env['HERDR_SOCKET_PATH'], '/run/user/1/herdr.sock');
        const before = process.env['HC_SOCKET'];
        await rig.port.changeHost('desktop', { isOn: null, socket: text('/run/user/1/hc.sock') });
        assert.equal(process.env['HERDR_SOCKET_PATH'], '/run/user/1/herdr.sock');
        assert.equal(process.env['HC_SOCKET'], before);
    });

    test('stopping the last host writes daemon.stopping with the daemon pid, answers stopping and refuses every later change and restart', async () => {
        isolate();
        const rig = rigOf();
        await rig.port.changeHost('terminal', { isOn: NO, socket: null });
        const last = valueOf(await rig.port.changeHost('desktop', { isOn: NO, socket: null }));
        assert.deepEqual([last.isOn, last.daemon], [NO, 'stopping']);
        assert.equal(readFileSync(join(rig.dir, 'daemon.stopping'), 'utf8').trim(), String(SELF));
        assert.equal(stopAskOf(rig.dir, SELF), 'asked');
        assert.deepEqual(rig.calls, ['follow desktop']);
        assert.deepEqual(rig.terminated, []);
        rig.timers.forEach((fire) => { fire(); });
        assert.deepEqual(rig.terminated, [SELF]);
        assert.equal(stopAskOf(rig.dir, SELF), 'asked');
        assert.deepEqual(await rig.port.changeHost('terminal', { isOn: YES, socket: null }), { kind: 'refused', reason: 'daemon-stopping', detail: null });
        assert.deepEqual(await rig.port.restart(), { kind: 'refused', reason: 'daemon-stopping', detail: null });
        assert.equal(valueOf(await rig.port.daemon()).state, 'stopping');
    });

    test('switching a host on removes its switch and follows both hosts', async () => {
        isolate();
        const rig = rigOf();
        writeFileSync(join(rig.dir, 'disabled'), '1\n');
        const answered = valueOf(await rig.port.changeHost('terminal', { isOn: YES, socket: null }));
        assert.equal(answered.isOn, YES);
        assert.equal(existsSync(join(rig.dir, 'disabled')), false);
        assert.deepEqual(rig.calls, ['follow terminal,desktop']);
    });

    test('a socket is recorded in hosts.json, followed at run time and written to the live file', async () => {
        isolate();
        const rig = rigOf();
        writeLiveHosts(rig.dir, { terminal: { socket: null, state: 'connected', at: AT } }, SELF);
        const answered = await rig.port.changeHost('terminal', { isOn: null, socket: text('/run/user/1/herdr.sock') });
        assert.equal(answered.kind, 'ok');
        assert.equal(readHostSockets(rig.dir).terminal?.socket, '/run/user/1/herdr.sock');
        assert.deepEqual(rig.calls, ['retarget terminal /run/user/1/herdr.sock']);
        assert.equal(readLiveHosts(rig.dir).terminal?.socket, '/run/user/1/herdr.sock');
        assert.equal(existsSync(join(rig.dir, 'disabled')), false);
    });

    test('an unknown host and a change that says nothing are refused as validation, with nothing written', async () => {
        isolate();
        const rig = rigOf();
        const nothing = await rig.port.changeHost('terminal', { isOn: null, socket: null });
        assert.deepEqual([nothing.kind, nothing.kind === 'refused' && nothing.reason], ['refused', 'validation']);
        const relative = await rig.port.changeHost('terminal', { isOn: null, socket: text('') });
        assert.equal(relative.kind === 'refused' && relative.reason, 'validation');
        assert.deepEqual(readHostSockets(rig.dir), {});
        assert.deepEqual(rig.calls, []);
    });

    test('restart hands over to the successor first, marks the stop, answers stopping, and signals the daemon only after the answer', async () => {
        isolate();
        const rig = rigOf();
        const answered = valueOf(await rig.port.restart());
        assert.equal(answered.state, 'stopping');
        assert.equal(rig.spawned.length, 1);
        assert.equal(rig.flags.askedAtSpawn, 'asked');
        const [command, flag, script, pid, ...successor] = rig.spawned[0] ?? [];
        assert.deepEqual([command, flag], ['sh', '-c']);
        assert.match(script ?? '', /kill -0 "\$1"/u);
        assert.equal(pid, 'sh');
        assert.equal(rig.spawned[0]?.[4], String(SELF));
        assert.ok(successor.some((word) => word.endsWith('ensure-daemon.ts') || word === 'ensure'), successor.join(' '));
        assert.equal(stopAskOf(rig.dir, SELF), 'asked');
        assert.deepEqual(rig.terminated, []);
        assert.equal(rig.timers.length, 1);
        rig.timers.forEach((fire) => { fire(); });
        assert.deepEqual(rig.terminated, [SELF]);
        assert.deepEqual(await rig.port.restart(), { kind: 'refused', reason: 'daemon-stopping', detail: null });
        assert.equal(rig.spawned.length, 1);
    });

    test('restart answers unknown, signals nothing and writes no marker when the successor cannot start', async () => {
        isolate();
        const rig = rigOf();
        rig.flags.spawnFails = true;
        assert.equal((await rig.port.restart()).kind, 'unknown');
        assert.deepEqual([rig.terminated, rig.timers.length], [[], 0]);
        assert.equal(stopAskOf(rig.dir, SELF), 'unasked');
    });
});

const nap = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

interface Found { readonly port: number; readonly token: string }

async function until(ready: () => boolean, what: string): Promise<void> {
    const deadline = Date.now() + 15_000;
    while (!ready() && Date.now() < deadline) { await nap(25); }
    assert.ok(ready(), what);
}

async function ask(found: Found, method: string, path: string, body?: object): Promise<{ readonly status: number; readonly json: unknown }> {
    const reply = await fetch(`http://127.0.0.1:${found.port}${path}`, { method, headers: { 'x-auth-token': found.token, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: reply.status, json: await reply.json() };
}

const GUI_ENV = (scratch: string): Record<string, string> => ({ TAB_RECAP_HOSTS: 'terminal', TAB_RECAP_GUI_DIR: join(scratch, 'gui-moved'), TAB_RECAP_API: '' });

describe('a daemon that runs the API', () => {
    test('a restart through the API answers 202, hands over, and the daemon exits 0 on an asked stop', { timeout: 60_000 }, async () => {
        const scratch = mkdtempSync(join(tmpdir(), 'api-restart-'));
        const world = await daemonWorld({ env: GUI_ENV(scratch), paced: true });
        const spawned: { args: string[]; cwd: unknown; detached: unknown; stdio: unknown }[] = [];
        useOsCalls({ spawn: (line, options): void => { spawned.push({ args: [line.command, ...line.args], cwd: options.cwd, detached: options.detached, stdio: options.stdio }); }, terminate: (pid): void => { world.signal(Number(pid), 'SIGTERM'); } });
        try {
            const child = world.daemon();
            await world.awaitLog(/daemon \d+ up, state in \S+/);
            const file = join(scratch, 'gui-moved', 'gui', 'api.json');
            await until(() => existsSync(file), 'api.json is written');
            const found = JSON.parse(readFileSync(file, 'utf8')) as Found;
            const status = await ask(found, 'GET', '/api/v1/daemon/');
            assert.deepEqual([status.status, field(status.json, 'pid'), field(status.json, 'state')], [200, child.pid, 'serving']);
            const restarted = await ask(found, 'POST', '/api/v1/daemon/_/restart/');
            assert.deepEqual([restarted.status, field(restarted.json, 'state')], [202, 'stopping']);
            assert.equal(spawned.length, 1);
            const [firstSpawn] = spawned;
            assert.ok(firstSpawn !== undefined);
            assert.equal(firstSpawn.args[4], String(child.pid));
            assert.equal(firstSpawn.detached, true);
            assert.equal(firstSpawn.stdio, 'ignore');
            assert.equal(typeof firstSpawn.cwd, 'string');
            assert.equal(await child.exited, 0);
            assert.equal(stopAskOf(must(parseDirectory(world.stateDir)), must(parsePid(child.pid))), 'asked');
            assert.match(world.log(), /a tab-recap command asked for it \(exit 0\)/u);
        } finally {
            useOsCalls(null);
            await world.close();
        }
    });

    test('stopping the last host through the API writes daemon.stopping first and the daemon exits 0', { timeout: 60_000 }, async () => {
        const scratch = mkdtempSync(join(tmpdir(), 'api-stop-'));
        const world = await daemonWorld({ env: GUI_ENV(scratch), paced: true });
        useOsCalls({ spawn: (): void => undefined, terminate: (pid): void => { world.signal(Number(pid), 'SIGTERM'); } });
        try {
            const child = world.daemon();
            await world.awaitLog(/daemon \d+ up, state in \S+/);
            const file = join(scratch, 'gui-moved', 'gui', 'api.json');
            await until(() => existsSync(file), 'api.json is written');
            const found = JSON.parse(readFileSync(file, 'utf8')) as Found;
            const hosts = await ask(found, 'GET', '/api/v1/hosts/');
            assert.deepEqual((field(hosts.json, 'results') as readonly unknown[]).map((each) => [field(each, 'id'), field(each, 'isOn')]), [['terminal', true]]);
            const stopped = await ask(found, 'PATCH', '/api/v1/hosts/terminal/', { isOn: false });
            assert.deepEqual([stopped.status, field(stopped.json, 'isOn'), field(stopped.json, 'daemon')], [200, false, 'stopping']);
            assert.equal(readFileSync(join(world.stateDir, 'daemon.stopping'), 'utf8').trim(), String(child.pid));
            assert.equal(existsSync(join(world.stateDir, 'disabled')), true);
            assert.equal(await child.exited, 0);
            assert.match(world.log(), /stopping: .* \(exit 0\)/u);
        } finally {
            useOsCalls(null);
            await world.close();
        }
    });
});
