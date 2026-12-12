import { test } from 'node:test';
import assert from 'node:assert/strict';
import { must, parseNonEmptyText, parseText, textOf } from '@stateforge-labs/session-ledger';
import { announcing } from '#src/daemon/commands/announce.ts';
import { announceHosts } from '#src/daemon/host-events.ts';
import type { DaemonApiPort, SettingsSaveView } from '#src/ports/daemon-commands.ts';
import { NO } from '#src/recap/domain/gui-tab-parts.ts';
import { parseRecapHostName } from '#src/ports/recap-host.ts';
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
