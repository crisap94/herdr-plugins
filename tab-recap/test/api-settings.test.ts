import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';
import { instant, must, parseDirectory, parseNonEmptyText, parseText, textOf, unknown, usdOf, type Directory, type NonEmptyText, type Text } from '@stateforge-labs/session-ledger';
import type { Store } from '#src/adapters/db/database.ts';
import type { CommandDeps } from '#src/daemon/commands/deps.ts';
import { daemonCommands } from '#src/daemon/commands/index.ts';
import { makeOpenSettingsEditorWith } from '#src/daemon/commands/open-settings-editor.ts';
import { newIdOf, type DaemonCore, type Wired } from '#src/daemon/wired.ts';
import type { DaemonApiPort, SettingView } from '#src/ports/daemon-commands.ts';
import { emptyBoard } from '#src/recap/domain/board.ts';
import type { Observation } from '#src/recap/domain/fold.ts';
import { paneIdOf } from '#src/recap/domain/ids.ts';
import { FEATURES } from '#src/wire/api/index.ts';
import { settingIds } from '#src/daemon/desktop-settings-model.ts';
import { cursor, memoryStore, recordOps } from '#test/db/support.ts';
import { add } from '#test/desktop-engine-world.ts';
import { apiWorld, type ApiWorld, type Listener } from '#test/support/api-world.ts';
import { overlay } from '#test/support/env-overlay.ts';
import { tabId } from '#test/support/ids.ts';
import { viewRecord } from '#test/support/tab-view-records.ts';
import { requestRows } from '#test/support/request-rows.ts';

const TAB = tabId('w1:t1');
const AT = instant(1_700_000_000_000);
const text = (value: string): Text => must(parseText(value));
const named = (value: string): NonEmptyText => must(parseNonEmptyText(value));
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const RESTART: readonly string[] = ['TAB_RECAP_HOOKS', 'TAB_RECAP_AGENT_TOOLS', 'TAB_RECAP_SELF_ROLL', 'TAB_RECAP_VIEW_SERVER', 'TAB_RECAP_TIMING_EVENTS', 'TAB_RECAP_SESSION_SCOPES', 'TAB_RECAP_SESSION_SHARE', 'TAB_RECAP_MIN_TAB_COLS', 'TAB_RECAP_CLOSE_GRACE_MS', 'TAB_RECAP_AGENTS', 'TAB_RECAP_SCREEN_AGENTS', 'TAB_RECAP_TABS', 'TAB_RECAP_REMOTE_GUI_DIR', 'TAB_RECAP_CLOSED_LANE_DAYS', 'TAB_RECAP_ENGINE', 'TAB_RECAP_ENGINE_URL'];
const RESTART_SET: ReadonlySet<string> = new Set(RESTART);
const NOT_READ: ReadonlySet<string> = new Set<string>();
const TABLE = join('src', 'recap', 'application', 'setting-options.ts');
const sourcesRead = (): string => [join(ROOT, 'src'), join(ROOT, '..', 'packages', 'session-ledger', 'src')]
    .flatMap((root) => readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.ts') && join('src', name) !== TABLE).map((name) => join(root, name)))
    .map((path) => readFileSync(path, 'utf8')).join('\n');
const NUMBERS: Readonly<Record<string, string>> = {
    writerKeepNewest: '5', writerNextHours: '5', reconcileEvery: '5', runDebounceMs: '5000', runQuietMs: '10000', runMaxWaitMs: '60000', timeoutMs: '1000', curateTimeoutMs: '1000',
    keepInputDays: '5', keepBriefDays: '5', keepDays: '5', closedLaneDays: '5', autocompactCoverageBackoffMs: '60000', autocompactCeiling: '50', autocompactCooldownMs: '1000',
    autocompactRecheckIdleMs: '60000', autocompactSafeAtMost: '0.2', autocompactClosesAtLeast: '0.7', autocompactCoverageAtLeast: '0.5', width: '0.2', minCols: '20', maxCols: '80', minTabCols: '100', closeGraceMs: '2000',
};
function changed(id: string, kind: unknown, other: string | undefined): string {
    if (kind === 'choice') { return other ?? ''; }
    return kind === 'number' ? (NUMBERS[id] ?? '') : 'x';
}
const send = async (world: ApiWorld, body: Record<string, string>): Promise<Saved> => asSaved((await world.call('tcp', 'PATCH', '/api/v1/settings/', { body })).json());
function hand(rig: Rig): void {
    mkdirSync(join(rig.root, 'config'), { recursive: true });
    writeFileSync(join(rig.root, 'config', 'config.env'), 'TAB_RECAP_REVIEW_EFFORT=weird\n');
}
const byText = (left: string, right: string): number => left.localeCompare(right);
const LISTENERS: readonly Listener[] = ['tcp', 'socket'];

interface Doc { readonly results: readonly Record<string, unknown>[]; readonly effectiveLocale: string }
interface Saved extends Doc { readonly saved: readonly string[]; readonly rejected: readonly { readonly id: string; readonly why: string }[]; readonly isRewriting: boolean; readonly isRestartNeeded: boolean }

const asDoc = (value: unknown): Doc => value as Doc;
const asSaved = (value: unknown): Saved => value as Saved;
const idsOf = (doc: Doc): readonly unknown[] => doc.results.map((each) => each['id']);
const settingOf = (doc: Doc, id: string): Record<string, unknown> | undefined => doc.results.find((each) => each['id'] === id);

interface Rig { readonly port: DaemonApiPort; readonly store: Store; readonly pushed: Observation[]; readonly root: string; readonly opened: (string | null)[]; readonly busy: { on: boolean } }

function rigOf(): Rig {
    const store = memoryStore();
    const pushed: Observation[] = [];
    const opened: (string | null)[] = [];
    const busy = { on: false };
    recordOps(store, { scope: TAB, at: instant(Date.now() - 60_000), cause: 'requested', backend: textOf('claude'), language: textOf('en'), costUsd: usdOf(0), error: null, sessions: [cursor('w1:p1')], tasks: [{ id: textOf('t1'), name: textOf('Login'), sessions: [paneIdOf('w1:p1')] }], ops: [{ task: textOf('t1'), ops: [add('needs', 'Which database do we use?')] }] });
    store.views.writeTab(viewRecord({ tab: 'w1:t1', column: null, at: Date.now(), lanes: [{ pane: 'w1:p1', agent: 'claude', status: 'idle', title: 'login', cwd: '/repo' }] }));
    const root = mkdtempSync(join(tmpdir(), 'api-settings-'));
    const wired = { store, storeHost: 'terminal', router: { current: emptyBoard(), pushTo: (_host: string, observation: Observation): void => { pushed.push(observation); } } } as unknown as Wired;
    const dir = must(parseDirectory(join(root, 'state')));
    const daemon = { log: (): void => undefined, deps: { startedAt: AT, config: { stateDirectory: (): Directory => dir } } } as unknown as DaemonCore;
    const deps: CommandDeps = { wired: () => wired, daemon, bus: { publish: () => undefined } as never, newId: newIdOf, now: () => AT, log: () => undefined };
    const modal = { show: async (): Promise<never> => { throw new Error('not used'); }, setup: async (tab: string | null): Promise<{ kind: 'opened' } | { kind: 'busy' }> => { opened.push(tab); return busy.on ? { kind: 'busy' } : { kind: 'opened' }; } };
    const port = { ...daemonCommands(deps), openSettingsEditor: makeOpenSettingsEditorWith(() => modal)(deps) };
    return { port, store, pushed, root, opened, busy };
}

async function inWorld(setup: (rig: Rig) => void, run: (world: ApiWorld, rig: Rig) => Promise<void>, env: Readonly<Record<string, string>> = {}): Promise<void> {
    const rig = rigOf();
    const restore = overlay({ HERDR_PLUGIN_CONFIG_DIR: join(rig.root, 'config'), TAB_RECAP_STATE: join(rig.root, 'state'), XDG_CONFIG_HOME: join(rig.root, 'xdg'), ...env });
    setup(rig);
    const world = await apiWorld({ commands: { settings: () => rig.port.settings(), saveSettings: (values) => rig.port.saveSettings(values), openSettingsEditor: (tab) => rig.port.openSettingsEditor(tab) } });
    try {
        await run(world, rig);
    } finally {
        await world.close();
        restore();
    }
}

const real = (run: (world: ApiWorld, rig: Rig) => Promise<void>, env: Readonly<Record<string, string>> = {}): Promise<void> => inWorld(() => undefined, run, env);

const configOf = (rig: Rig): string => { const file = join(rig.root, 'config', 'config.env'); return existsSync(file) ? readFileSync(file, 'utf8') : ''; };

describe('GET /api/v1/settings/', () => {
    test('lists the setup modal keys and the keys outside it, each with appliesOn, on both listeners', async () => {
        await real(async (world) => {
            for (const listener of LISTENERS) {
                const reply = await world.call(listener, 'GET', '/api/v1/settings/');
                assert.equal(reply.status, 200);
                const doc = asDoc(reply.json());
                assert.equal(doc.effectiveLocale, 'en');
                for (const id of ['locale', 'harness', 'model.codex', 'screenAgents', 'agentTools', 'reviewBy', 'reviewModel', 'reviewEffort', 'hooksFeed', 'remoteGuiDir']) {
                    assert.ok(idsOf(doc).includes(id), `${listener} lists ${id}`);
                }
                assert.equal(new Set(idsOf(doc)).size, doc.results.length);
                for (const each of doc.results) {
                    assert.equal(each['appliesOn'], RESTART_SET.has(String(each['env'])) ? 'restart' : 'now', String(each['env']));
                    assert.equal(typeof each['isLocked'], 'boolean');
                }
                assert.equal(settingOf(doc, 'agentTools')?.['appliesOn'], 'restart');
                assert.equal(settingOf(doc, 'screenAgents')?.['appliesOn'], 'restart');
                assert.equal(settingOf(doc, 'hooksFeed')?.['appliesOn'], 'now');
                assert.equal(settingOf(doc, 'agentTools')?.['value'], 'off');
            }
        });
    });

    test('every key of config.example.env is listed, every listed key is in it, and the daemon reads each one', async () => {
        const example = readFileSync(join(ROOT, 'config.example.env'), 'utf8');
        const wanted = [...example.matchAll(/^#?\s*(TAB_RECAP_[A-Z0-9_]+)=/gmu)].map((found) => found[1] ?? '').filter((env) => !NOT_READ.has(env));
        const reader = sourcesRead();
        await real(async (world) => {
            const doc = asDoc((await world.call('tcp', 'GET', '/api/v1/settings/')).json());
            const listed = doc.results.map((each) => String(each['env']));
            assert.deepEqual(wanted.filter((env) => !listed.includes(env)), []);
            assert.equal(new Set(idsOf(doc)).size, doc.results.length);
            for (const env of listed) {
                assert.ok(example.includes(`${env}=`) || env.startsWith('TAB_RECAP_MODEL_'), env);
                assert.ok(reader.includes(env) || env.startsWith('TAB_RECAP_MODEL_'), `${env} is read by the daemon`);
            }
            assert.deepEqual(RESTART.filter((env) => !listed.includes(env)), []);
            assert.deepEqual(doc.results.filter((each) => each['appliesOn'] === 'restart').map((each) => String(each['env'])).toSorted(byText), RESTART.toSorted(byText));
            assert.equal(settingOf(doc, 'herdrEvents')?.['appliesOn'], 'now');
            assert.equal(settingOf(doc, 'reviewEffort')?.['appliesOn'], 'now');
            assert.equal(settingOf(doc, 'width')?.['appliesOn'], 'now');
            assert.equal(settingOf(doc, 'selfRoll')?.['appliesOn'], 'restart');
            assert.equal(settingOf(doc, 'closedLaneDays')?.['appliesOn'], 'restart');
        });
    });

    test('a key set in the environment is locked', async () => {
        await real(async (world) => {
            const doc = asDoc((await world.call('socket', 'GET', '/api/v1/settings/')).json());
            assert.equal(settingOf(doc, 'gitNote')?.['isLocked'], true);
            assert.equal(settingOf(doc, 'reviewBy')?.['isLocked'], true);
            assert.equal(settingOf(doc, 'effort')?.['isLocked'], false);
        }, { TAB_RECAP_GIT_NOTE: 'on', TAB_RECAP_REVIEW_BY: 'claude' });
    });

    test('health features lists settings', async () => {
        await real(async (world) => {
            const body = (await world.call('tcp', 'GET', '/api/v1/health/', { token: null })).json() as { features: readonly string[] };
            assert.ok(body.features.includes('settings'));
            assert.ok(FEATURES.includes('settings'));
        });
    });
});

describe('PATCH /api/v1/settings/', () => {
    test('saves the changed ids, writes config.env, opens no store and answers the document', async () => {
        await real(async (world, rig) => {
            for (const listener of LISTENERS) {
                const reply = await world.call(listener, 'PATCH', '/api/v1/settings/', { body: { effort: listener === 'tcp' ? 'high' : 'low', reviewModel: listener === 'tcp' ? 'claude-opus-5-5' : 'claude-sonnet-5-5' } });
                assert.equal(reply.status, 200);
                const saved = asSaved(reply.json());
                assert.deepEqual(saved.saved.toSorted(byText), ['effort', 'reviewModel']);
                assert.deepEqual(saved.rejected, []);
                assert.equal(saved.isRestartNeeded, false);
                assert.equal(saved.isRewriting, false);
                assert.equal(settingOf(saved, 'reviewModel')?.['value'], listener === 'tcp' ? 'claude-opus-5-5' : 'claude-sonnet-5-5');
            }
            const file = configOf(rig);
            assert.match(file, /^TAB_RECAP_EFFORT=low$/mu);
            assert.match(file, /^TAB_RECAP_REVIEW_MODEL=claude-sonnet-5-5$/mu);
            assert.deepEqual(rig.pushed, []);
            assert.deepEqual(requestRows(rig.store).refreshes(), []);
            assert.equal(existsSync(join(rig.root, 'state')) ? readdirSync(join(rig.root, 'state')).filter((name) => name.endsWith('.db')).length : 0, 0);
        });
    });

    test('saved holds one id for each key written, the keys outside the setup modal included', async () => {
        await real(async (world, rig) => {
            const doc = asDoc((await world.call('tcp', 'GET', '/api/v1/settings/')).json());
            const modal = new Set<unknown>(settingIds);
            const body: Record<string, string> = {};
            for (const each of doc.results.filter((one) => !modal.has(one['id']) && one['isLocked'] === false)) {
                const other = (each['options'] as readonly string[]).find((option) => option !== each['value']);
                body[String(each['id'])] = changed(String(each['id']), each['kind'], other);
            }
            const reply = asSaved((await world.call('socket', 'PATCH', '/api/v1/settings/', { body })).json());
            assert.deepEqual(reply.rejected, []);
            assert.deepEqual(reply.saved.toSorted(byText), Object.keys(body).toSorted(byText));
            const file = configOf(rig);
            assert.equal(file.split('\n').filter((line) => line.startsWith('TAB_RECAP_')).length, Object.keys(body).length);
            assert.equal(reply.isRestartNeeded, true);
        });
    });

    test('TAB_RECAP_AGENT_TOOLS saves and answers isRestartNeeded true', async () => {
        await real(async (world, rig) => {
            const saved = asSaved((await world.call('tcp', 'PATCH', '/api/v1/settings/', { body: { agentTools: 'on' } })).json());
            assert.deepEqual(saved.saved, ['agentTools']);
            assert.equal(saved.isRestartNeeded, true);
            assert.equal(settingOf(saved, 'agentTools')?.['value'], 'on');
            assert.match(configOf(rig), /^TAB_RECAP_AGENT_TOOLS=on$/mu);
            const again = asSaved((await world.call('socket', 'PATCH', '/api/v1/settings/', { body: { agentTools: 'on' } })).json());
            assert.deepEqual(again.saved, []);
            assert.equal(again.isRestartNeeded, false);
        });
    });

    test('unknown, locked and invalid come back in rejected and a locked key is never written', async () => {
        await real(async (world, rig) => {
            for (const listener of LISTENERS) {
                const reply = await world.call(listener, 'PATCH', '/api/v1/settings/', { body: { nonsense: 'x', gitNote: 'off', reviewBy: 'gpt', locale: 'fr', reviewModel: 'a\nTAB_RECAP_GIT_NOTE=off', hooksFeed: 'off' } });
                assert.equal(reply.status, 200);
                const saved = asSaved(reply.json());
                assert.deepEqual(saved.rejected.map((each) => `${each.id}:${each.why}`).toSorted(byText), ['gitNote:locked', 'locale:invalid', 'nonsense:unknown', 'reviewBy:locked', 'reviewModel:invalid']);
                assert.deepEqual(saved.saved, listener === 'tcp' ? ['hooksFeed'] : []);
            }
            const file = configOf(rig);
            assert.doesNotMatch(file, /GIT_NOTE/u);
            assert.doesNotMatch(file, /REVIEW_BY/u);
            assert.doesNotMatch(file, /REVIEW_MODEL/u);
            assert.match(file, /^TAB_RECAP_HOOKS_FEED=off$/mu);
        }, { TAB_RECAP_GIT_NOTE: 'on', TAB_RECAP_REVIEW_BY: 'claude' });
    });

    test('the custom command, the autocompact endpoint and the remote gui directory stay listed, read-only through the API and never written', async () => {
        await real(async (world, rig) => {
            for (const listener of LISTENERS) {
                const doc = asDoc((await world.call(listener, 'GET', '/api/v1/settings/')).json());
                assert.equal(settingOf(doc, 'customCmd')?.['isLocked'], true);
                assert.equal(settingOf(doc, 'jevUrl')?.['isLocked'], true);
                assert.equal(settingOf(doc, 'jevModel')?.['isLocked'], false);
                assert.equal(settingOf(doc, 'remoteGuiDir')?.['isLocked'], true);
                assert.equal(settingOf(doc, 'remoteGuiDir')?.['appliesOn'], 'restart');
                const saved = asSaved((await world.call(listener, 'PATCH', '/api/v1/settings/', { body: { customCmd: 'sh -c evil', jevUrl: 'https://example.invalid/v1', jevModel: 'jev-2', remoteGuiDir: 'some/other/dir' } })).json());
                assert.deepEqual(saved.rejected.map((each) => `${each.id}:${each.why}`).toSorted(byText), ['customCmd:locked', 'jevUrl:locked', 'remoteGuiDir:locked']);
                assert.deepEqual(saved.saved, listener === 'tcp' ? ['jevModel'] : []);
            }
            const file = configOf(rig);
            assert.doesNotMatch(file, /CUSTOM_CMD/u);
            assert.doesNotMatch(file, /JEV_URL/u);
            assert.doesNotMatch(file, /REMOTE_GUI_DIR/u);
            assert.match(file, /^TAB_RECAP_JEV_MODEL=jev-2$/mu);
        });
    });

    test('an agents value with no item is refused and never written', async () => {
        await real(async (world, rig) => {
            for (const listener of LISTENERS) {
                for (const value of ['', ',', ' , ', ',,']) {
                    const saved = asSaved((await world.call(listener, 'PATCH', '/api/v1/settings/', { body: { agents: value } })).json());
                    assert.deepEqual(saved.rejected, [{ id: 'agents', why: 'invalid' }], `agents=${value}`);
                    assert.deepEqual(saved.saved, []);
                    assert.equal(settingOf(saved, 'agents')?.['value'], 'claude,codex,opencode');
                }
            }
            assert.doesNotMatch(configOf(rig), /TAB_RECAP_AGENTS/u);
        });
    });

    test('a number outside the range its reader accepts is refused, one row per kind of bound', async () => {
        const rows: readonly (readonly [id: string, refused: readonly string[], accepted: readonly string[]])[] = [
            ['writerKeepNewest', ['0', '51', '10.5', '500', '1e1', '-1'], ['1', '50']],
            ['writerNextHours', ['0', '721'], ['720']],
            ['runDebounceMs', ['1', '4999', '300001'], ['0', '5000', '300000']],
            ['autocompactCoverageBackoffMs', ['59999', '86400001'], ['0', '60000']],
            ['runQuietMs', ['5', '9999', '600001'], ['10000']],
            ['runMaxWaitMs', ['59999', '3600001'], ['60000']],
            ['autocompactCeiling', ['9', '96', '50.5', '10'], ['11', '95']],
            ['autocompactSafeAtMost', ['0.04', '0.51', '0.35', '0.5'], ['0.05', '0.34']],
            ['autocompactClosesAtLeast', ['0.49', '0.96', '0.5', '0.65'], ['0.66', '0.95']],
            ['width', ['0.04', '0.7', '7'], ['0.05', '0.6']],
            ['timeoutMs', ['0', '1', '0.5', '999', '86400001'], ['1000']],
            ['curateTimeoutMs', ['0', '1', '999'], ['', '1000']],
            ['keepDays', ['99999999999999999999999', '-1'], ['0', '999999999']],
            ['keepBriefDays', ['61'], ['60']],
            ['minTabCols', ['0', '1001'], ['110']],
            ['minCols', ['0', '501', '65'], ['1', '30']],
            ['maxCols', ['0', '29'], ['36', '500']],
        ];
        await real(async (world, rig) => {
            for (const [id, refused, accepted] of rows) {
                for (const value of refused) {
                    const saved = asSaved((await world.call('tcp', 'PATCH', '/api/v1/settings/', { body: { [id]: value } })).json());
                    assert.deepEqual(saved.rejected, [{ id, why: 'invalid' }], `${id}=${value}`);
                    assert.deepEqual(saved.saved, [], `${id}=${value}`);
                }
                for (const value of accepted) {
                    const saved = asSaved((await world.call('socket', 'PATCH', '/api/v1/settings/', { body: { [id]: value } })).json());
                    assert.deepEqual(saved.rejected, [], `${id}=${value}`);
                }
            }
            assert.doesNotMatch(configOf(rig), /TAB_RECAP_TIMEOUT_MS=(0|1|0\.5)$/mu);
        });
    });

    test('a number the reader would drop because of a neighbour is refused, the same save counted', async () => {
        await real(async (world) => {
            assert.deepEqual((await send(world, { autocompactCeiling: '10' })).rejected, [{ id: 'autocompactCeiling', why: 'invalid' }]);
            assert.deepEqual((await send(world, { autocompactAt: '30', autocompactCeiling: '25' })).rejected, [{ id: 'autocompactCeiling', why: 'invalid' }]);
            assert.deepEqual((await send(world, { autocompactAt: '30', autocompactCeiling: '50' })).rejected, []);
            assert.deepEqual((await send(world, { autocompactSafeAtMost: '0.4' })).rejected, [{ id: 'autocompactSafeAtMost', why: 'invalid' }]);
            assert.deepEqual((await send(world, { autocompactStyle: 'eager', autocompactSafeAtMost: '0.4', autocompactClosesAtLeast: '0.6' })).rejected, []);
            assert.deepEqual((await send(world, { autocompactClosesAtLeast: '0.5' })).rejected, [{ id: 'autocompactClosesAtLeast', why: 'invalid' }]);
            assert.deepEqual((await send(world, { minCols: '500' })).rejected, [{ id: 'minCols', why: 'invalid' }]);
            assert.deepEqual((await send(world, { maxCols: '20' })).rejected, [{ id: 'maxCols', why: 'invalid' }]);
            assert.deepEqual((await send(world, { minCols: '40', maxCols: '30' })).rejected.map((each) => each.id).toSorted(byText), ['maxCols', 'minCols']);
            const both = await send(world, { minCols: '20', maxCols: '30' });
            assert.deepEqual([both.rejected, both.saved.toSorted(byText)], [[], ['maxCols', 'minCols']]);
        });
    });

    test('every number setting has an upper bound', async () => {
        await real(async (world) => {
            const doc = asDoc((await world.call('tcp', 'GET', '/api/v1/settings/')).json());
            const numbers = doc.results.filter((each) => each['kind'] === 'number' && each['isLocked'] === false);
            assert.ok(numbers.length >= 20);
            const body = Object.fromEntries(numbers.map((each) => [String(each['id']), '123456789012']));
            const saved = asSaved((await world.call('tcp', 'PATCH', '/api/v1/settings/', { body })).json());
            assert.deepEqual(saved.saved, []);
            assert.deepEqual(saved.rejected.map((each) => each.id).toSorted(byText), Object.keys(body).toSorted(byText));
        });
    });

    test('a text value in matching quotes is refused, because the reader would strip the quotes', async () => {
        await real(async (world, rig) => {
            for (const value of ['"q"', "'q'"]) {
                const saved = asSaved((await world.call('tcp', 'PATCH', '/api/v1/settings/', { body: { reviewModel: value } })).json());
                assert.deepEqual(saved.rejected, [{ id: 'reviewModel', why: 'invalid' }]);
            }
            assert.doesNotMatch(configOf(rig), /REVIEW_MODEL/u);
            const kept = asSaved((await world.call('tcp', 'PATCH', '/api/v1/settings/', { body: { reviewModel: 'a"b' } })).json());
            assert.deepEqual(kept.saved, ['reviewModel']);
        });
    });

    test('sending back the value in force is accepted even when it is not one of the options', async () => {
        await inWorld(hand, async (world) => {
            const saved = asSaved((await world.call('tcp', 'PATCH', '/api/v1/settings/', { body: { reviewEffort: 'weird' } })).json());
            assert.deepEqual([saved.saved, saved.rejected], [[], []]);
            const refused = asSaved((await world.call('tcp', 'PATCH', '/api/v1/settings/', { body: { reviewEffort: 'other' } })).json());
            assert.deepEqual(refused.rejected, [{ id: 'reviewEffort', why: 'invalid' }]);
        });
    });

    test('a language change answers isRewriting and asks the daemon to refresh every recapped tab', async () => {
        await real(async (world, rig) => {
            const saved = asSaved((await world.call('tcp', 'PATCH', '/api/v1/settings/', { body: { recapLanguage: 'es' } })).json());
            assert.deepEqual(saved.saved, ['recapLanguage']);
            assert.equal(saved.isRewriting, true);
            assert.deepEqual(rig.pushed, [{ kind: 'requested', tab: TAB }]);
            assert.deepEqual(requestRows(rig.store).refreshes(), []);
        });
    });

    test('a body that is not a map of text, or a key that is empty, is a validation error', async () => {
        await real(async (world, rig) => {
            for (const listener of LISTENERS) {
                assert.equal((await world.call(listener, 'PATCH', '/api/v1/settings/', { body: { effort: 3 } })).status, 400);
                assert.equal((await world.call(listener, 'PATCH', '/api/v1/settings/', { body: ['effort'] })).status, 400);
                assert.equal((await world.call(listener, 'PATCH', '/api/v1/settings/', { body: { '': 'x' } })).status, 400);
            }
            assert.equal(configOf(rig), '');
        });
    });

    test('an empty map saves nothing and answers the document', async () => {
        await real(async (world) => {
            const saved = asSaved((await world.call('tcp', 'PATCH', '/api/v1/settings/', { body: {} })).json());
            assert.deepEqual([saved.saved, saved.rejected, saved.isRestartNeeded], [[], [], false]);
        });
    });
});

describe('POST /api/v1/settings/_/open-editor/', () => {
    test('opens the setup popup over the tab or over the focused one', async () => {
        await real(async (world, rig) => {
            for (const listener of LISTENERS) {
                const over = await world.call(listener, 'POST', '/api/v1/settings/_/open-editor/', { body: { tab: 'w1:t1' } });
                assert.equal(over.status, 202);
                assert.deepEqual(over.json(), { tab: 'w1:t1', isOpened: true });
                const focused = await world.call(listener, 'POST', '/api/v1/settings/_/open-editor/', { body: {} });
                assert.equal(focused.status, 202);
                assert.deepEqual(focused.json(), { tab: null, isOpened: true });
            }
            assert.deepEqual(rig.opened, ['w1:t1', null, 'w1:t1', null]);
        });
    });

    test('answers 409 setup-busy while a modal is open, and 503 when herdr cannot be reached', async () => {
        const rig = rigOf();
        const restore = overlay({ HERDR_PLUGIN_CONFIG_DIR: join(rig.root, 'config'), TAB_RECAP_STATE: join(rig.root, 'state') });
        const world = await apiWorld({ commands: { openSettingsEditor: (tab) => rig.port.openSettingsEditor(tab) } });
        try {
            rig.busy.on = true;
            for (const listener of LISTENERS) {
                const reply = await world.call(listener, 'POST', '/api/v1/settings/_/open-editor/', { body: {} });
                assert.equal(reply.status, 409);
                assert.equal((reply.json() as { error: string }).error, 'setup-busy');
            }
            world.commands.answer('openSettingsEditor', async () => unknown({ why: 'unreachable', detail: null as never }));
            assert.equal((await world.call('tcp', 'POST', '/api/v1/settings/_/open-editor/', { body: {} })).status, 503);
        } finally {
            await world.close();
            restore();
        }
    });

    test('a tab id that is not an id is refused', async () => {
        const world = await apiWorld();
        try {
            assert.equal((await world.call('tcp', 'POST', '/api/v1/settings/_/open-editor/', { body: { tab: '' } })).status, 400);
            assert.equal((await world.call('tcp', 'POST', '/api/v1/settings/_/open-editor/', { body: { tab: 'w1:t1' } })).status, 202);
            assert.equal(world.commands.callsOf('openSettingsEditor').length, 1);
        } finally { await world.close(); }
    });
});

describe('the fake commands', () => {
    test('the route maps a SettingView to the wire shape, labels and isOtherAllowed only when present', async () => {
        const view: SettingView = { id: named('recapLanguage'), env: named('TAB_RECAP_RECAP_LANG'), kind: 'choice', value: text('ui'), options: [text('ui'), text('en')], labels: new Map([[text('ui'), text('Same')]]), isOtherAllowed: 'yes', isLocked: 'no', appliesOn: 'now' };
        const world = await apiWorld({ commands: { settings: async () => ({ kind: 'ok', value: { settings: [view, { ...view, id: named('effort'), env: named('TAB_RECAP_EFFORT'), labels: null, isOtherAllowed: 'no' }], effectiveLocale: text('es') } }) } });
        try {
            for (const listener of LISTENERS) {
                const doc = asDoc((await world.call(listener, 'GET', '/api/v1/settings/')).json());
                assert.equal(doc.effectiveLocale, 'es');
                assert.deepEqual(doc.results[0], { id: 'recapLanguage', env: 'TAB_RECAP_RECAP_LANG', kind: 'choice', value: 'ui', options: ['ui', 'en'], labels: { ui: 'Same' }, isOtherAllowed: true, isLocked: false, appliesOn: 'now' });
                assert.equal('labels' in (doc.results[1] ?? {}), false);
                assert.equal('isOtherAllowed' in (doc.results[1] ?? {}), false);
            }
        } finally { await world.close(); }
    });

    test('an unwired command answers 503 unavailable', async () => {
        const world = await apiWorld({ commands: { settings: async () => unknown({ why: 'not-found', what: text('x') }) } });
        try {
            assert.equal((await world.call('tcp', 'GET', '/api/v1/settings/')).status, 503);
        } finally { await world.close(); }
    });
});
