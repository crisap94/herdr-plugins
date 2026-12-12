import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { instant, must, textOf, type Instant } from '@stateforge-labs/session-ledger';
import { en } from '#src/i18n/en.ts';
import { parsePid } from '#src/recap/domain/pid.ts';
import { DESKTOP_WORDS, FEATURES, ROUTES, TERMINAL_WORDS } from '#src/wire/api/index.ts';
import type { Feature, WordGroup, WordRoute } from '#src/wire/api/index.ts';
import { apiWorld, type ApiWorld } from '#test/support/api-world.ts';
import { connect } from '../bin/api/connect.ts';
import type { ConnectIo } from '../bin/api/connect.ts';
import type { CliName, FallbackIo, GroupCall, GroupRun } from '../bin/api/fallback.ts';
import { lifecycleRun, type LifecycleWorld } from '../bin/api/lifecycle.ts';
import { tabsRun, type TabsWorld } from '../bin/api/tabs.ts';
import { runWork } from '../bin/api/work.ts';

interface Row {
    readonly cli: CliName;
    readonly word: string;
    readonly route: WordRoute;
}

const D11_LOCAL = ['autocompact', 'eval', 'hooks', 'import-sessions', 'mcp', 'pane', 'rollback'];
const GROUPS: ReadonlySet<WordGroup> = new Set<WordGroup>(['tabs', 'lifecycle', 'work']);
const LEGACY_CODE = 7;
const CLIENT = '3.21.0';
const ENV = { HERDR_TAB_ID: 'tab-1', HERDR_PANE_ID: 'pane-1', TAB_RECAP_LOCALE: 'en' };
const AT = instant(1_700_000_000_000);
const DISCOVERY = '/r/desktop/api.json';

const ARGV: Readonly<Record<string, readonly string[]>> = {
    'terminal show': ['show'], 'terminal column': ['column'], 'terminal columns': ['columns'], 'terminal refresh': ['refresh'], 'terminal configure': ['configure'],
    'terminal start': ['start'], 'terminal startup': ['startup'], 'terminal ensure': ['ensure'], 'terminal stop': ['stop'], 'terminal toggle': ['toggle'], 'terminal status': ['status'],
    'terminal compact': ['compact'], 'terminal handoff': ['handoff', '--from', 'pane-1', '--to', 'pane-2', '--note', 'go on'], 'terminal backend': ['backend', 'claude'],
    'desktop refresh': ['refresh', 'tab-1'], 'desktop doc': ['doc', 'tab-1'], 'desktop ensure': ['ensure'], 'desktop start': ['start'], 'desktop stop': ['stop'], 'desktop status': ['status'], 'desktop settings': ['settings'],
};

const rowsOf = (cli: CliName, table: Readonly<Record<string, WordRoute>>): readonly Row[] => Object.entries(table).map(([word, route]) => ({ cli, word, route }));
const ROWS: readonly Row[] = [...rowsOf('terminal', TERMINAL_WORDS), ...rowsOf('desktop', DESKTOP_WORDS)];
const labelOf = (row: Row): string => `${row.cli} ${row.word}`;
const ROUTED = new Set<Feature>(ROUTES.flatMap((route) => (route.feature === null ? [] : [route.feature])));
const open: ApiWorld[] = [];

afterEach(async () => {
    await Promise.all(open.splice(0).map((each) => each.close()));
});

test('no word is legacy: every word of both CLIs is api or local', () => {
    assert.deepEqual(ROWS.filter((row) => row.route.kind === 'legacy').map(labelOf), []);
    assert.deepEqual(ROWS.filter((row) => row.route.kind !== 'api' && row.route.kind !== 'local').map(labelOf), []);
});

test('every api word is served by a group module and names a feature that ROUTES has', () => {
    const api = ROWS.filter((row) => row.route.kind === 'api');
    assert.deepEqual(api.filter((row) => !GROUPS.has(row.route.group)).map(labelOf), []);
    assert.deepEqual(api.filter((row) => row.route.feature === null || !ROUTED.has(row.route.feature)).map(labelOf), []);
    assert.deepEqual([...ROUTED].filter((feature) => !FEATURES.includes(feature)), []);
});

test('every local word is a local command of design D11, in the local group, with no feature', () => {
    const local = ROWS.filter((row) => row.route.kind === 'local');
    assert.deepEqual(local.map((row) => row.word).toSorted(), D11_LOCAL);
    assert.deepEqual(local.filter((row) => row.route.group !== 'local' || row.route.feature !== null).map(labelOf), []);
    assert.deepEqual(ROWS.filter((row) => row.cli === 'desktop' && row.route.kind === 'local').map(labelOf), []);
});

test('the fallback table names an argv for every api word and for nothing else', () => {
    assert.deepEqual(Object.keys(ARGV).toSorted(), ROWS.filter((row) => row.route.kind === 'api').map(labelOf).toSorted());
});

const tabsWorld = (): TabsWorld => ({ env: ENV, messages: en.cli, sleep: (): Promise<void> => Promise.resolve(), backendCommand: '/p', holder: (): Promise<boolean> => Promise.resolve(true), waited: (): void => undefined });
const lifecycleWorld = (): LifecycleWorld => ({ env: ENV, messages: en.cli, locale: 'en', stateDirectory: '/state', head: () => [], tail: () => [], languageSource: () => 'system' });
const workWorld = { env: ENV, now: (): number => 0, pause: (): Promise<void> => Promise.resolve(), holder: (): Promise<boolean> => Promise.resolve(true) };

const RUNS: Readonly<Record<string, GroupRun>> = { tabs: tabsRun(tabsWorld), lifecycle: lifecycleRun(lifecycleWorld), work: (call) => runWork(call, workWorld) };

const discovery = (world: ApiWorld): ConnectIo => ({
    locations: { stateDir: '/r', guiDir: '/r/desktop' },
    exists: () => false,
    read: (path) => (path === DISCOVERY ? JSON.stringify({ version: 1, port: world.tcp.port, token: world.tcp.token, pid: 1, startedAt: 1 }) : null),
});

async function served(features: readonly Feature[], groups?: readonly (Feature | 'health')[]): Promise<ApiWorld> {
    const identity = { pid: must(parsePid(4242)), plugin: textOf(CLIENT), features, startedAt: (): Instant => AT };
    const world = await apiWorld({ ...(groups === undefined ? {} : { groups }), context: { identity } });
    open.push(world);
    return world;
}

async function runWord(world: ApiWorld, row: Row): Promise<{ readonly code: number; readonly legacy: number; readonly err: readonly string[] }> {
    const state = { legacy: 0, err: [] as string[] };
    const io: FallbackIo & { readonly out: (line: string) => void } = { connect: () => connect(discovery(world)), plugin: () => CLIENT, err: (line) => { state.err.push(line); }, out: () => undefined };
    const call: GroupCall = { cli: row.cli, word: row.word, argv: ARGV[labelOf(row)] ?? [], io, legacy: () => { state.legacy += 1; return Promise.resolve(LEGACY_CODE); } };
    const run = RUNS[row.route.group];
    assert.ok(run !== undefined, labelOf(row));
    const code = await run(call);
    return { code, legacy: state.legacy, err: state.err };
}

const stays = (row: Row): boolean => row.route.kind === 'api' && (row.route.group === 'lifecycle' || row.word === 'backend' || row.word === 'settings');

for (const [name, features] of [['a daemon that lists no feature', []], ['a daemon that lists every feature but serves no group', FEATURES]] as const) {
    test(`with every group missing (${name}), a tab or work word says the daemon must restart, a lifecycle or offline word runs its local path, and the daemon runs no command`, async () => {
        const world = await served(features, ['health']);
        const seen: string[] = [];
        for (const row of ROWS.filter((each) => each.route.kind === 'api')) {
            const ran = await runWord(world, row);
            seen.push(`${labelOf(row)}: code ${ran.code}, legacy ${ran.legacy}, said ${ran.err.length}`);
        }
        assert.deepEqual(seen, ROWS.filter((row) => row.route.kind === 'api').map((row) => (stays(row) ? `${labelOf(row)}: code ${LEGACY_CODE}, legacy 1, said 0` : `${labelOf(row)}: code 1, legacy 0, said 1`)));
        assert.deepEqual(world.commands.calls, []);
    });
}

test('the proof bites: with every group served, a tab word goes through the daemon and its previous path stays unused', async () => {
    const world = await served(FEATURES);
    const row = ROWS.find((each) => labelOf(each) === 'terminal refresh');
    assert.ok(row !== undefined);
    const ran = await runWord(world, row);
    assert.deepEqual([ran.code, ran.legacy, ran.err], [0, 0, []]);
    assert.deepEqual(world.commands.calls.map((call) => call.name), ['refresh']);
});
