import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { instant, must, textOf } from '@stateforge-labs/session-ledger';
import { en } from '#src/i18n/en.ts';
import type { DaemonApiPort } from '#src/ports/daemon-commands.ts';
import { parsePid } from '#src/recap/domain/pid.ts';
import { codeVersion } from '#src/adapters/os/plugin-version.ts';
import { FEATURES } from '#src/wire/api/index.ts';
import type { Feature } from '#src/wire/api/index.ts';
import { apiWorld, type ApiWorld } from '#test/support/api-world.ts';
import { connect } from '../bin/api/connect.ts';
import { NOT_RUNNING, olderLine, RESTARTING } from '../bin/api/fallback.ts';
import type { FallbackIo, GroupCall } from '../bin/api/fallback.ts';
import { tabsRun } from '../bin/api/tabs.ts';
import type { TabsWorld } from '../bin/api/tabs.ts';

const CLIENT = '3.21.0';
const DAEMON_PLUGIN = codeVersion() ?? CLIENT;
const TAB = 'tab-1';
const AT = instant(1_700_000_000_000);
const text = (value: string): ReturnType<typeof textOf> => textOf(value);

interface Run {
    readonly code: number;
    readonly out: string[];
    readonly err: string[];
    readonly legacy: number;
    readonly slept: number[];
}

interface Rig {
    readonly world: ApiWorld | null;
    thin(cli: 'terminal' | 'desktop', argv: readonly string[], env?: Record<string, string | undefined>, plugin?: string, holder?: boolean): Promise<Run>;
}

const open: ApiWorld[] = [];

afterEach(async () => {
    await Promise.all(open.splice(0).map((each) => each.close()));
});

async function rig(commands: Partial<DaemonApiPort> | null, groups?: readonly (Feature | 'health')[]): Promise<Rig> {
    const world = commands === null ? null : await apiWorld({ commands, ...(groups === undefined ? {} : { groups }), context: { identity: { pid: must(parsePid(4242)), plugin: text(CLIENT), features: [...FEATURES], startedAt: () => AT } } });
    if (world !== null) { open.push(world); }
    const connection = (): Promise<Awaited<ReturnType<typeof connect>>> => (world === null ? Promise.resolve(null) : connect({
        locations: { stateDir: '/none', guiDir: '/gui' },
        exists: () => false,
        read: (path) => (path.endsWith('api.json') ? JSON.stringify({ version: 1, port: world.tcp.port, token: world.tcp.token, pid: 1, startedAt: 1 }) : null),
    }));
    return {
        world,
        thin: async (cli, argv, env = {}, plugin = CLIENT, holder = false) => {
            const out: string[] = [];
            const err: string[] = [];
            const slept: number[] = [];
            const state = { legacy: 0 };
            const io: FallbackIo & { readonly out: (line: string) => void } = { connect: connection, plugin: () => plugin, err: (line) => { err.push(line); }, out: (line) => { out.push(line); } };
            const call: GroupCall = { cli, word: argv[0] ?? '', argv, io, legacy: () => { state.legacy += 1; return Promise.resolve(5); } };
            const tabs: TabsWorld = { env: { HERDR_TAB_ID: TAB, ...env }, messages: en.cli, sleep: (ms) => { slept.push(ms); return Promise.resolve(); }, backendCommand: '/plugin/bin/tab-recap.mjs', holder: () => Promise.resolve(holder), waited: () => undefined };
            const code = await tabsRun(() => tabs)(call);
            return { code, out, err, legacy: state.legacy, slept };
        },
    };
}

const requested = `tab-recap: ${en.cli.requested(text(TAB))}`;

const refused = (): Promise<{ kind: 'refused'; reason: 'unknown-tab'; detail: null }> => Promise.resolve({ kind: 'refused', reason: 'unknown-tab', detail: null });

describe('the terminal tab words', () => {
    test('refresh asks the refresh route for the tab of the pane and prints the queued line', async () => {
        const r = await rig({});
        assert.deepEqual(await r.thin('terminal', ['refresh']), { code: 0, out: [requested], err: [], legacy: 0, slept: [] });
        assert.deepEqual(r.world?.commands.callsOf('refresh').map((call) => call.args), [[TAB]]);
    });

    test('column toggles this tab and prints the toggled line; columns toggles all and prints its line', async () => {
        const r = await rig({});
        const one = await r.thin('terminal', ['column']);
        assert.deepEqual([one.code, one.out], [0, [`tab-recap: ${en.cli.columnToggled(text(TAB))}`]]);
        const all = await r.thin('terminal', ['columns']);
        assert.deepEqual([all.code, all.out], [0, [`tab-recap: ${en.cli.columnsToggled}`]]);
        assert.deepEqual(r.world?.commands.callsOf('toggleColumn').map((call) => call.args), [[TAB], ['all']]);
    });

    test('show opens the expanded view of the tab and prints nothing', async () => {
        const r = await rig({});
        assert.deepEqual(await r.thin('terminal', ['show']), { code: 0, out: [], err: [], legacy: 0, slept: [] });
        assert.deepEqual(r.world?.commands.callsOf('openView').map((call) => call.args), [[TAB]]);
    });

    test('configure waits the open delay, then opens the settings editor for the tab', async () => {
        const r = await rig({});
        const done = await r.thin('terminal', ['configure'], { TAB_RECAP_OPEN_DELAY_MS: '40' });
        assert.deepEqual([done.code, done.out, done.err, done.slept], [0, [], [], [40]]);
        assert.deepEqual(r.world?.commands.callsOf('openSettingsEditor').map((call) => call.args), [[TAB]]);
    });

    test('configure while the editor is open prints the busy line and exits 1', async () => {
        const r = await rig({ openSettingsEditor: () => Promise.resolve({ kind: 'refused', reason: 'setup-busy', detail: null }) });
        const done = await r.thin('terminal', ['configure']);
        assert.deepEqual([done.code, done.err], [1, [`tab-recap: ${en.cli.setupBusy(text('/plugin/bin/tab-recap.mjs backend'))}`]]);
    });

    test('a word that needs a tab and finds none says so and exits 3 without calling the daemon', async () => {
        const r = await rig({});
        for (const word of ['refresh', 'show', 'column']) {
            const done = await r.thin('terminal', [word], { HERDR_TAB_ID: undefined });
            assert.deepEqual([done.code, done.err], [3, [`tab-recap: 3 — ${en.cli.tabUnknown}`]], word);
        }
        assert.deepEqual(r.world?.commands.calls, []);
    });

    test('an unknown tab is a 404 said once with exit 1', async () => {
        const r = await rig({ refresh: refused, openView: refused, toggleColumn: refused });
        for (const word of ['refresh', 'show', 'column']) {
            const done = await r.thin('terminal', [word]);
            assert.deepEqual([done.code, done.err, done.legacy], [1, ['tab-recap: 1 — unknown-tab'], 0], word);
        }
    });

    test('with no daemon every tab word says the daemon is not running and exits 1', async () => {
        const r = await rig(null);
        for (const word of ['refresh', 'show', 'column', 'columns']) {
            const done = await r.thin('terminal', [word]);
            assert.deepEqual([done.code, done.err, done.legacy], [1, [NOT_RUNNING], 0], word);
        }
    });

    test('configure with no daemon and no lock holder runs the previous path, which opens the modal through herdr', async () => {
        const r = await rig(null);
        const done = await r.thin('terminal', ['configure']);
        assert.deepEqual([done.code, done.err, done.legacy], [5, [], 1]);
    });
});

describe('a live daemon lock holder with no endpoint', () => {
    test('every terminal tab word says the daemon is restarting, except configure, which runs its local path', async () => {
        const r = await rig(null);
        for (const word of ['refresh', 'show', 'column', 'columns']) {
            const done = await r.thin('terminal', [word], {}, CLIENT, true);
            assert.deepEqual([done.code, done.err, done.legacy], [1, [RESTARTING], 0], word);
        }
        const configure = await r.thin('terminal', ['configure'], {}, CLIENT, true);
        assert.deepEqual([configure.code, configure.err, configure.legacy], [5, [], 1]);
    });

    test('every desktop tab word says the daemon is restarting', async () => {
        const r = await rig(null);
        for (const word of ['refresh', 'doc']) {
            const done = await r.thin('desktop', [word, TAB], {}, CLIENT, true);
            assert.deepEqual([done.code, done.err, done.legacy], [1, [RESTARTING], 0], word);
        }
    });
});

describe('the desktop tab words', () => {
    test('refresh takes the tab from the argument', async () => {
        const r = await rig({});
        assert.deepEqual(await r.thin('desktop', ['refresh', 'tab-9']), { code: 0, out: [`tab-recap: ${en.cli.requested(text('tab-9'))}`], err: [], legacy: 0, slept: [] });
        assert.deepEqual(r.world?.commands.callsOf('refresh').map((call) => call.args), [['tab-9']]);
    });

    test('refresh and doc with no tab argument exit 2 and name the tab as unknown', async () => {
        const r = await rig({});
        for (const word of ['refresh', 'doc']) {
            const done = await r.thin('desktop', [word]);
            assert.deepEqual([done.code, done.err], [2, [`tab-recap: 2 — ${en.cli.tabUnknown}`]], word);
        }
    });

    test('doc prints the published document, and a lane from another machine keeps its machine field', async () => {
        const r = await rig({});
        const document = { version: 1, tab: TAB, lanes: [{ pane: 'p1' }, { pane: 'p2', machine: 'build-box' }] };
        writeFileSync(join(r.world?.dir ?? '', `${TAB}.json`), JSON.stringify(document));
        const done = await r.thin('desktop', ['doc', TAB]);
        assert.equal(done.code, 0);
        assert.deepEqual(JSON.parse(done.out[0] ?? 'null'), document);
        assert.equal('machine' in (JSON.parse(done.out[0] ?? 'null').lanes[0] as object), false);
    });

    test('doc of a tab with no published file runs the previous path, which builds the document from the store', async () => {
        const r = await rig({});
        const done = await r.thin('desktop', ['doc', 'tab-missing']);
        assert.deepEqual([done.code, done.out, done.err, done.legacy], [5, [], [], 1]);
    });

    test('with no daemon the desktop words say the daemon is not running', async () => {
        const r = await rig(null);
        assert.deepEqual((await r.thin('desktop', ['doc', TAB])).err, [NOT_RUNNING]);
        assert.deepEqual((await r.thin('desktop', ['refresh', TAB])).err, [NOT_RUNNING]);
    });
});

describe('a daemon that is older than this client', () => {
    test('a daemon that serves no tabs, columns or settings group says the daemon must restart, and no tab word runs a previous path', async () => {
        const r = await rig({}, ['health']);
        for (const word of ['refresh', 'show', 'column', 'columns', 'configure']) {
            const done = await r.thin('terminal', [word]);
            assert.deepEqual([done.code, done.legacy, done.err], [1, 0, [olderLine(DAEMON_PLUGIN, CLIENT)]], word);
        }
        for (const argv of [['refresh', TAB], ['doc', TAB]]) {
            const done = await r.thin('desktop', argv);
            assert.deepEqual([done.code, done.legacy, done.err], [1, 0, [olderLine(DAEMON_PLUGIN, CLIENT)]], argv.join(' '));
        }
        assert.deepEqual(r.world?.commands.calls, []);
    });

    test('configure that meets an older daemon waits no open delay and runs nothing', async () => {
        const r = await rig({}, ['health']);
        const done = await r.thin('terminal', ['configure'], { TAB_RECAP_OPEN_DELAY_MS: '400' });
        assert.deepEqual([done.code, done.legacy, done.slept], [1, 0, []]);
    });

    test('a daemon plugin older than the client names both versions and asks for a restart', async () => {
        const r = await rig({});
        const done = await r.thin('terminal', ['refresh'], {}, '99.0.0');
        assert.deepEqual([done.code, done.legacy, done.err], [1, 0, [olderLine(DAEMON_PLUGIN, '99.0.0')]]);
    });

    test('a column route that answers 404 not-found says the daemon must restart', async () => {
        const r = await rig({}, ['health', 'tabs', 'settings']);
        const done = await r.thin('terminal', ['column']);
        assert.deepEqual([done.code, done.legacy, done.err], [1, 0, [olderLine(DAEMON_PLUGIN, CLIENT)]]);
    });
});
