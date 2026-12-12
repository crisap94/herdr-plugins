import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { instant, must, textOf } from '@stateforge-labs/session-ledger';
import { en } from '#src/i18n/en.ts';
import { parsePid } from '#src/recap/domain/pid.ts';
import { FEATURES } from '#src/wire/api/index.ts';
import { apiWorld, type ApiWorld } from '#test/support/api-world.ts';
import { connect, desktopLocationsOf, endpointsOf } from '../bin/api/connect.ts';
import type { ConnectIo } from '../bin/api/connect.ts';
import { RESTARTING, type FallbackIo, type GroupCall } from '../bin/api/fallback.ts';
import { tabsRun } from '../bin/api/tabs.ts';
import type { TabsWorld } from '../bin/api/tabs.ts';
import { runWork } from '../bin/api/work.ts';

const ROOT = '/r';
const DESKTOP = '/r/desktop';
const OWN_FILE = '/r/desktop/gui/api.json';
const AT = instant(1_700_000_000_000);

const open: ApiWorld[] = [];

afterEach(async () => {
    await Promise.all(open.splice(0).map((each) => each.close()));
});

const fileOf = (world: ApiWorld | null, socket: string): string => JSON.stringify({ version: 1, port: world?.tcp.port ?? 4000, token: world?.tcp.token ?? 't', pid: 1, startedAt: 1, socket });

const io = (world: ApiWorld | null, locations: ConnectIo['locations']): ConnectIo => ({
    locations,
    exists: () => false,
    read: (path) => (path === OWN_FILE ? fileOf(world, '/r/desktop/api/api.sock') : null),
});

const TERMINAL = { stateDir: ROOT, guiDir: DESKTOP };

test('a discovery file whose socket is not the api.sock of the CLI state folder gives no endpoint', () => {
    assert.deepEqual(endpointsOf(io(null, TERMINAL)), []);
    assert.deepEqual(endpointsOf(io(null, { stateDir: DESKTOP, guiDir: DESKTOP })).map((endpoint) => endpoint.kind), ['tcp']);
});

test('the desktop CLI looks in the desktop folder when the merge is blocked, and in the root otherwise', () => {
    const roots = { root: ROOT, state: DESKTOP };
    assert.deepEqual(desktopLocationsOf(roots, false), { stateDir: ROOT, guiDir: DESKTOP });
    assert.deepEqual(desktopLocationsOf(roots, true), { stateDir: DESKTOP, guiDir: DESKTOP });
    assert.deepEqual(endpointsOf(io(null, desktopLocationsOf(roots, false))), []);
    assert.deepEqual(endpointsOf(io(null, desktopLocationsOf(roots, true))).map((endpoint) => endpoint.kind), ['tcp']);
});

async function served(): Promise<ApiWorld> {
    const world = await apiWorld({ context: { identity: { pid: must(parsePid(4242)), plugin: textOf('3.21.0'), features: [...FEATURES], startedAt: () => AT } } });
    open.push(world);
    return world;
}

function callOf(world: ApiWorld, word: string, legacy: { count: number }, errors: string[] = []): GroupCall {
    const fallback: FallbackIo & { readonly out: (line: string) => void } = { connect: () => connect(io(world, TERMINAL)), plugin: () => '3.21.0', err: (line) => { errors.push(line); }, out: () => undefined };
    return { cli: 'terminal', word, argv: [word], io: fallback, legacy: () => { legacy.count += 1; return Promise.resolve(7); } };
}

test('with only the discovery file of the desktop-own daemon, a terminal tab word says the daemon is restarting, runs no previous path and the daemon is never called', async () => {
    const world = await served();
    const legacy = { count: 0 };
    const tabs: TabsWorld = { env: { HERDR_TAB_ID: 'tab-1' }, messages: en.cli, sleep: (): Promise<void> => Promise.resolve(), backendCommand: '/p', holder: (): Promise<boolean> => Promise.resolve(true), waited: (): void => undefined };
    const errors: string[] = [];
    assert.equal(await tabsRun(() => tabs)(callOf(world, 'refresh', legacy, errors)), 1);
    assert.deepEqual([legacy.count, world.commands.calls, errors], [0, [], [RESTARTING]]);
});

test('with only the discovery file of the desktop-own daemon, a work word says the daemon is restarting, runs no previous path and the daemon is never called', async () => {
    const world = await served();
    const legacy = { count: 0 };
    const errors: string[] = [];
    const code = await runWork(callOf(world, 'compact', legacy, errors), { env: { HERDR_TAB_ID: 'tab-1', HERDR_PANE_ID: 'pane-1', TAB_RECAP_LOCALE: 'en' }, now: (): number => 0, pause: (): Promise<void> => Promise.resolve(), holder: (): Promise<boolean> => Promise.resolve(true) });
    assert.deepEqual([code, legacy.count, world.commands.calls, errors], [1, 0, [], [RESTARTING]]);
});
