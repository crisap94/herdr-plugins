import { test } from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { instant, must, parseNonEmptyText, parseText, textOf } from '@stateforge-labs/session-ledger';
import { announcing } from '#src/daemon/commands/announce.ts';
import { daemonCommands } from '#src/daemon/commands/index.ts';
import { followHosts, type Followed } from '#src/daemon/state.ts';
import { newIdOf, type DaemonCore, type Wired } from '#src/daemon/wired.ts';
import { announceHosts } from '#src/daemon/host-events.ts';
import type { DaemonApiPort, SettingsSaveView } from '#src/ports/daemon-commands.ts';
import { NO, YES } from '#src/recap/domain/gui-tab-parts.ts';
import { parseRecapHostName } from '#src/ports/recap-host.ts';
import { parsePid } from '#src/recap/domain/pid.ts';
import type { HostState } from '#src/adapters/os/hosts-file.ts';
import type { RecapHostName } from '#src/ports/recap-host.ts';
import { apiWorld, type ApiWorld } from '#test/support/api-world.ts';
import { fakeDaemonCommands } from './fakes/daemon-commands.ts';

const host = must(parseRecapHostName('terminal'));
const noSave: SettingsSaveView = { settings: [], effectiveLocale: textOf('en'), saved: [], rejected: [], isRewriting: NO, isRestartNeeded: NO };
const saved: SettingsSaveView = { ...noSave, saved: [must(parseNonEmptyText('TAB_RECAP_LOCALE'))] };

const topics = async (world: ApiWorld): Promise<readonly unknown[]> => {
    const reply = await world.call('tcp', 'GET', '/api/v1/events/?since=0&wait=0');
    const results: unknown = Reflect.get(reply.json() as object, 'results');
    return (results as readonly object[]).map((event) => [Reflect.get(event, 'topic'), Reflect.get(event, 'tab')]);
};

const portOf = (world: ApiWorld, seed: Partial<DaemonApiPort> = {}): DaemonApiPort => announcing(fakeDaemonCommands(seed), world.bus);

test('a save that saved something, a host change and a restart each put their topic in the event list', async () => {
    const world = await apiWorld();
    try {
        const port = portOf(world, { saveSettings: async () => ({ kind: 'ok', value: saved }) });
        await port.saveSettings(new Map());
        await port.changeHost(host, { isOn: null, socket: null });
        await port.restart();
        assert.deepEqual(await topics(world), [['settings', null], ['hosts', null], ['daemon', null]]);
    } finally {
        await world.close();
    }
});

test('a save that saved nothing, a failed save and a refused host change put nothing', async () => {
    const world = await apiWorld();
    try {
        const port = portOf(world, {
            saveSettings: async (values) => (values.size === 0 ? { kind: 'ok', value: noSave } : { kind: 'unknown', why: { why: 'unreadable', detail: textOf('disk') } } as never),
            changeHost: async () => ({ kind: 'refused', reason: 'validation', detail: null }),
        });
        await port.saveSettings(new Map());
        await port.saveSettings(new Map([[must(parseNonEmptyText('A')), must(parseText('b'))]]));
        await port.changeHost(host, { isOn: null, socket: null });
        assert.deepEqual(await topics(world), []);
    } finally {
        await world.close();
    }
});

test('a host change or a restart that answers stopping announces the daemon', async () => {
    const world = await apiWorld();
    try {
        const port = portOf(world, { changeHost: async () => ({ kind: 'refused', reason: 'daemon-stopping', detail: null }), restart: async () => ({ kind: 'refused', reason: 'daemon-stopping', detail: null }) });
        await port.changeHost(host, { isOn: null, socket: null });
        await port.restart();
        assert.deepEqual(await topics(world), [['daemon', null], ['daemon', null]]);
    } finally {
        await world.close();
    }
});

test('the decorator keeps every other member of the port as it was', async () => {
    const world = await apiWorld();
    try {
        const inner = fakeDaemonCommands();
        const port = announcing(inner, world.bus);
        const kept = Object.keys(inner).filter((name) => !['saveSettings', 'changeHost', 'restart'].includes(name));
        for (const name of kept) { assert.equal(Reflect.get(port, name), Reflect.get(inner, name), name); }
    } finally {
        await world.close();
    }
});

test('a host state change publishes hosts once, and the first look publishes nothing', async () => {
    const world = await apiWorld();
    try {
        const states = new Map<RecapHostName, HostState>([['terminal', 'connected']]);
        const feed = { hosts: { states: (): ReadonlyMap<RecapHostName, HostState> => states }, daemonBus: world.bus };
        announceHosts(feed);
        announceHosts(feed);
        assert.deepEqual(await topics(world), []);
        states.set('terminal', 'off');
        announceHosts(feed);
        announceHosts(feed);
        assert.deepEqual(await topics(world), [['hosts', null]]);
    } finally {
        await world.close();
    }
});

test('daemonCommands puts the hosts topic on its bus after a host change', async () => {
    const world = await apiWorld();
    try {
        const started: string[] = [];
        const root = mkdtempSync(join(tmpdir(), 'event-topics-'));
        const wired = { storeHost: 'terminal', wanted: (): readonly string[] => ['terminal'], hosts: { names: (): readonly string[] => ['terminal'], states: (): ReadonlyMap<string, string> => new Map([['terminal', 'connected']]), socketOf: (): undefined => undefined, follow: (next: readonly string[]): void => { started.push(...next); } } } as unknown as Wired;
        const daemon = { deps: { self: must(parsePid(4_194_778)), sockets: () => ({ terminal: null, desktop: null }), timers: { sleep: (): Promise<void> => Promise.resolve(), after: (): (() => void) => () => undefined }, config: { stateDirectory: () => root } } } as unknown as DaemonCore;
        const port = daemonCommands({ wired: () => wired, daemon, bus: world.bus, newId: newIdOf, now: () => instant(1), log: (): void => undefined });
        assert.equal((await port.changeHost(host, { isOn: YES, socket: null })).kind, 'ok');
        assert.deepEqual(started, ['terminal']);
        assert.deepEqual(await topics(world), [['hosts', null]]);
        assert.equal((await port.changeHost(host, { isOn: null, socket: null })).kind, 'refused');
        assert.deepEqual(await topics(world), [['hosts', null]]);
    } finally {
        await world.close();
    }
});

test('followHosts publishes hosts when a host state changes between two polls', async () => {
    const world = await apiWorld();
    try {
        const states = new Map<RecapHostName, HostState>([['terminal', 'connected']]);
        const followed = { hosts: { states: (): ReadonlyMap<RecapHostName, HostState> => states, follow: (): void => undefined }, wanted: (): readonly RecapHostName[] => ['terminal'], live: { write: (): void => undefined }, daemonBus: world.bus } as unknown as Followed;
        followHosts(followed, () => undefined);
        followHosts(followed, () => undefined);
        assert.deepEqual(await topics(world), []);
        states.set('terminal', 'off');
        followHosts(followed, () => undefined);
        assert.deepEqual(await topics(world), [['hosts', null]]);
    } finally {
        await world.close();
    }
});
