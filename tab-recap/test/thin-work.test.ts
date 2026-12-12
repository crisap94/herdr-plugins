import assert from 'node:assert/strict';
import { test } from 'node:test';
import { instant, must, parseNonEmptyText, parseText, type NonEmptyText, type Text } from '@stateforge-labs/session-ledger';
import { messagesFor } from '#src/i18n/index.ts';
import { NO, YES } from '#src/recap/domain/gui-tab-parts.ts';
import { HANDOFF_OUTCOME_ROWS, exitCodeOf, parseHandoffOutcome } from '#src/recap/domain/handoff-outcome.ts';
import { createClient } from '#src/wire/api/index.ts';
import type { ApiAnswer, ApiClient, HandoffJson, HealthJson } from '#src/wire/api/index.ts';
import type { HandoffView, SettingView } from '#src/ports/daemon-commands.ts';
import { apiWorld, type ApiWorld } from '#test/support/api-world.ts';
import { FAKE_HANDOFF_ID, FAKE_PANE, FAKE_TAB } from '#test/fakes/daemon-commands.ts';
import { runWork, type World } from '../bin/api/work.ts';
import type { Connection } from '../bin/api/connect.ts';
import type { FallbackIo, GroupCall } from '../bin/api/fallback.ts';

interface Seen {
    readonly out: string[];
    readonly err: string[];
    legacy: number;
}

const ENV = { HERDR_TAB_ID: String(FAKE_TAB), HERDR_PANE_ID: String(FAKE_PANE), TAB_RECAP_LOCALE: 'en' };
const text = (value: string): Text => must(parseText(value));
const named = (value: string): NonEmptyText => must(parseNonEmptyText(value));
const english = messagesFor('en').cli;
const AT = instant(1_700_000_000_000);

const orNull = (value: string | null | undefined): Text | null => (value === undefined || value === null ? null : text(value));

const handoffView = (state: HandoffView['state'], answer: { readonly outcome: string; readonly reason: string | null; readonly text: string | null } | null = null): HandoffView => ({
    id: FAKE_HANDOFF_ID, tab: FAKE_TAB, from: FAKE_PANE, to: FAKE_PANE, state, outcome: orNull(answer?.outcome), reason: orNull(answer?.reason), createdAt: AT, updatedAt: AT, text: orNull(answer?.text),
});

const sentOf = (world: ApiWorld): ReadonlyMap<unknown, unknown> => {
    const [first] = world.commands.callsOf('saveSettings').map((call) => call.args[0] as ReadonlyMap<unknown, unknown>);
    return first ?? new Map();
};

const setting = (id: string, env: string, value: string): SettingView => ({ id: named(id), env: named(env), kind: 'choice', value: text(value), options: [], labels: null, isOtherAllowed: NO, isLocked: NO, appliesOn: 'now' });

async function connectionTo(world: ApiWorld, groups?: boolean): Promise<Connection | null> {
    const client = createClient({ kind: 'tcp', port: world.tcp.port, token: world.tcp.token });
    const health = await client.health();
    return groups === false || health === null ? null : { client, health };
}

function ioOf(seen: Seen, connection: Connection | null): FallbackIo & { readonly out: (line: string) => void } {
    const plugin = connection !== null && 'plugin' in connection.health ? connection.health.plugin : '0.0.0';
    return { out: (line) => { seen.out.push(line); }, err: (line) => { seen.err.push(line); }, connect: () => Promise.resolve(connection), plugin: () => plugin };
}

interface Run {
    readonly code: number;
    readonly seen: Seen;
    readonly pauses: readonly number[];
}

async function runIn(world: ApiWorld, argv: readonly string[], options: { readonly cli?: GroupCall['cli']; readonly env?: Readonly<Record<string, string>>; readonly now?: World['now']; readonly connected?: boolean; readonly holder?: boolean } = {}): Promise<Run> {
    const seen: Seen = { out: [], err: [], legacy: 0 };
    const connection = await connectionTo(world, options.connected);
    const call: GroupCall = { cli: options.cli ?? 'terminal', word: argv[0] ?? '', argv, io: ioOf(seen, connection), legacy: () => { seen.legacy += 1; return Promise.resolve(7); } };
    const ticks = { at: 0 };
    const pauses: number[] = [];
    const code = await runWork(call, { env: options.env ?? ENV, now: options.now ?? ((): number => { ticks.at += 10_000; return ticks.at; }), pause: (ms) => { pauses.push(ms); return Promise.resolve(); }, holder: () => Promise.resolve(options.holder === true) });
    return { code, seen, pauses };
}

async function inWorld(body: (world: ApiWorld) => Promise<void>, groups?: readonly ('compactions' | 'handoffs' | 'settings' | 'health')[]): Promise<void> {
    const world = await apiWorld(groups === undefined ? {} : { groups });
    try {
        await body(world);
    } finally {
        await world.close();
    }
}

test('compact posts the tab, the pane and the note, and prints the daemon text', async () => {
    await inWorld(async (world) => {
        const done = await runIn(world, ['compact', '--note', 'keep the plan']);
        assert.deepEqual([done.code, done.seen.out, done.seen.err, done.seen.legacy], [0, ['tab-recap: queued'], [], 0]);
        const [call] = world.commands.callsOf('compact');
        assert.deepEqual(call?.args, [{ tab: FAKE_TAB, pane: FAKE_PANE, note: 'keep the plan', origin: 'operator' }]);
    });
});

test('compact with no note leaves the note out so the daemon may ask for one, and an empty note is sent as empty', async () => {
    await inWorld(async (world) => {
        await runIn(world, ['compact']);
        await runIn(world, ['compact', '--note', '  ']);
        const notes = world.commands.callsOf('compact').map((call) => (call.args[0] as { note: string | null }).note);
        assert.deepEqual(notes, [null, '']);
    });
});

test('compact sends again without the pane when the daemon refuses the caller pane, and keeps the error only when the second answer refuses too', async () => {
    await inWorld(async (world) => {
        for (const reason of ['unknown-pane', 'not-a-lane', 'unsupported'] as const) {
            world.commands.answer('compact', (ask) => Promise.resolve(ask.pane === null ? { kind: 'ok', value: { compactions: [], isAskingNote: NO, text: text('no lane to compact') } } : { kind: 'refused', reason, detail: null }));
            const done = await runIn(world, ['compact']);
            assert.deepEqual([done.code, done.seen.out, done.seen.err], [0, ['tab-recap: no lane to compact'], []], reason);
        }
        assert.deepEqual(world.commands.callsOf('compact').map((call) => (call.args[0] as { pane: unknown }).pane), [FAKE_PANE, null, FAKE_PANE, null, FAKE_PANE, null]);
        world.commands.answer('compact', () => Promise.resolve({ kind: 'refused', reason: 'unsupported', detail: text('the lane has no plan') }));
        const refused = await runIn(world, ['compact']);
        assert.deepEqual([refused.code, refused.seen.out, refused.seen.err], [1, [], ['tab-recap: 1 — unsupported: the lane has no plan']]);
    });
});

test('compact answered 503 daemon-stopping says the daemon is restarting and queues nothing', async () => {
    await inWorld(async (world) => {
        world.commands.answer('compact', () => Promise.resolve({ kind: 'refused', reason: 'daemon-stopping' as never, detail: null }));
        const done = await runIn(world, ['compact']);
        assert.deepEqual([done.code, done.seen.legacy, done.seen.err], [1, 0, ['tab-recap: 1 — the daemon is restarting, try again']]);
    });
});

test('the lines the client words itself take the locale of the daemon, not of the caller env', async () => {
    await inWorld(async (world) => {
        world.commands.answer('settings', () => Promise.resolve({ kind: 'ok', value: { settings: [], effectiveLocale: text('es') } }));
        world.commands.answer('handoffById', () => Promise.resolve({ kind: 'ok', value: handoffView('taken') }));
        const done = await runIn(world, DELIVER, { env: { ...ENV, TAB_RECAP_LOCALE: 'en', LANG: 'en_US.UTF-8' } });
        assert.deepEqual(done.seen.err, [`tab-recap: 1 — ${messagesFor('es').cli.handoff['failed.notAnsweredMayDeliver']}`]);
    });
});

test('handoff --print words a refusal of any outcome kind with the catalog line', async () => {
    const row = HANDOFF_OUTCOME_ROWS.find((each) => each.outcome === 'failed' && each.reason === 'source-unreadable');
    assert.ok(row !== undefined);
    await inWorld(async (world) => {
        world.commands.answer('previewHandoff', () => Promise.resolve({ kind: 'refused', reason: 'handoff-refused', detail: text('source-unreadable') }));
        const done = await runIn(world, ['handoff', '--print', '--from', 'pane-1']);
        assert.deepEqual(done.seen.err, [`tab-recap: 1 — ${english.handoff[row.message]}`]);
    });
});

test('compact waits the delay of the expanded view before it posts', async () => {
    await inWorld(async (world) => {
        const done = await runIn(world, ['compact'], { env: { ...ENV, TAB_RECAP_COMPACT_DELAY_MS: '400' } });
        assert.deepEqual([done.code, done.pauses], [0, [400]]);
    });
});

test('a compact with no tab, a bad flag or help runs the legacy path, which words the usage itself', async () => {
    await inWorld(async (world) => {
        for (const [argv, env] of [[['compact'], {}], [['compact', '--bogus'], ENV], [['compact', '--help'], ENV], [['compact', '--tab', 'x'], ENV], [['compact', 'extra'], ENV]] as const) {
            const done = await runIn(world, argv, { env });
            assert.deepEqual([done.code, done.seen.legacy, world.commands.callsOf('compact').length], [7, 1, 0], argv.join(' '));
        }
    });
});

const DELIVER = ['handoff', '--from', 'pane-1', '--to', 'pane-2', '--note', 'go on'];

test('handoff posts the request and follows its resource to the same exit code and line as the legacy report, for every stored outcome', async () => {
    for (const row of HANDOFF_OUTCOME_ROWS.filter((each) => each.storable && each.reason !== 'source-unavailable')) {
        await inWorld(async (world) => {
            const given = handoffView('answered', { outcome: row.outcome, reason: row.reason, text: String(english.handoff[row.message]) });
            const waits: string[] = [];
            world.commands.answer('handoffById', (_id, wait) => { waits.push(String(wait)); return Promise.resolve({ kind: 'ok', value: waits.length === 1 ? handoffView('taken') : given }); });
            const done = await runIn(world, DELIVER);
            const exit = exitCodeOf(must(parseHandoffOutcome(row.outcome, row.reason)));
            const line = String(english.handoff[row.message]);
            assert.equal(done.code, exit, `${row.outcome} ${String(row.reason)}`);
            assert.deepEqual(exit === 0 ? done.seen.out : done.seen.err, [exit === 0 ? `tab-recap: ${line}` : `tab-recap: ${exit} — ${line}`], `${row.outcome} ${String(row.reason)}`);
            assert.deepEqual(waits, ['25000', '25000']);
        });
    }
});

test('a live source the daemon calls unavailable prints the line like a closed source, and runs no previous path', async () => {
    await inWorld(async (world) => {
        const refused = handoffView('answered', { outcome: 'refused', reason: 'source-unavailable', text: String(english.handoff['refused.sourceUnavailable']) });
        world.commands.answer('handoffById', () => Promise.resolve({ kind: 'ok', value: refused }));
        const live = await runIn(world, DELIVER);
        assert.deepEqual([live.code, live.seen.legacy, live.seen.err], [1, 0, [`tab-recap: 1 — ${english.handoff['refused.sourceUnavailable']}`]]);
        const closed = await runIn(world, ['handoff', '--from-closed', 'pane-1', '--tab', 'tab-1', '--closed-at', '1700000000000', '--to', 'pane-2'], { env: {} });
        assert.deepEqual([closed.code, closed.seen.legacy, closed.seen.err], [1, 0, [`tab-recap: 1 — ${english.handoff['refused.sourceUnavailable']}`]]);
    });
});

test('handoff sends the body without note text in the query, and idempotent retries carry a key', async () => {
    await inWorld(async (world) => {
        world.commands.answer('handoffById', () => Promise.resolve({ kind: 'ok', value: handoffView('answered', { outcome: 'delivered', reason: null, text: String(english.handoff.delivered) }) }));
        const done = await runIn(world, [...DELIVER, '--refresh']);
        assert.equal(done.code, 0);
        const [ask] = world.commands.callsOf('handoff').map((call) => call.args[0]);
        assert.deepEqual(ask, { tab: FAKE_TAB, from: FAKE_PANE, to: must(parseText('pane-2')), note: 'go on', isRefreshFirst: YES, closed: null });
    });
});

test('handoff to a deadline answers the not-answered line and exit 1 with the same code as the legacy timeout', async () => {
    await inWorld(async (world) => {
        world.commands.answer('handoffById', () => Promise.resolve({ kind: 'ok', value: handoffView('taken') }));
        const done = await runIn(world, DELIVER);
        assert.deepEqual([done.code, done.seen.out, done.seen.err], [1, [], [`tab-recap: 1 — ${english.handoff['failed.notAnsweredMayDeliver']}`]]);
        assert.ok(world.commands.callsOf('handoffById').length >= 2);
    });
});

test('handoff from a closed lane posts the closed source and takes its tab from --tab', async () => {
    await inWorld(async (world) => {
        world.commands.answer('handoffById', () => Promise.resolve({ kind: 'ok', value: handoffView('answered', { outcome: 'delivered', reason: null, text: text('ok') }) }));
        const done = await runIn(world, ['handoff', '--from-closed', 'pane-1', '--tab', 'tab-1', '--closed-at', '1700000000000', '--to', 'pane-2'], { env: {} });
        assert.equal(done.code, 0);
        const [ask] = world.commands.callsOf('handoff').map((call) => call.args[0]);
        assert.deepEqual((ask as { closed: unknown }).closed, { pane: FAKE_PANE, closedAt: 1_700_000_000_000 });
    });
});

test('handoff --print posts the preview and prints the text, with the info line on the error stream', async () => {
    await inWorld(async (world) => {
        world.commands.answer('previewHandoff', () => Promise.resolve({ kind: 'ok', value: { tab: FAKE_TAB, from: FAKE_PANE, to: null, text: text('the handoff text'), info: text('2 files unreadable') } }));
        const done = await runIn(world, ['handoff', '--print', '--from', 'pane-1']);
        assert.deepEqual([done.code, done.seen.out, done.seen.err], [0, ['the handoff text'], ['tab-recap: 2 files unreadable']]);
        const refused = await (async (): Promise<Run> => {
            world.commands.answer('previewHandoff', () => Promise.resolve({ kind: 'refused', reason: 'handoff-refused', detail: text('not-a-lane') }));
            return runIn(world, ['handoff', '--print', '--from', 'pane-1']);
        })();
        assert.deepEqual([refused.code, refused.seen.err], [1, [`tab-recap: 1 — ${english.handoff['refused.notALane']}`]]);
    });
});

test('handoff --list-closed runs the legacy path until the closed lane carries its agent and name', async () => {
    await inWorld(async (world) => {
        const done = await runIn(world, ['handoff', '--list-closed', '--tab', 'tab-1'], { env: {} });
        assert.deepEqual([done.code, done.seen.legacy, done.seen.out, world.commands.callsOf('closedLanes').length], [7, 1, [], 0]);
    });
});

test('a 404 unknown-pane on the create or the preview is said, and runs no previous path', async () => {
    await inWorld(async (world) => {
        world.commands.answer('handoff', () => Promise.resolve({ kind: 'refused', reason: 'unknown-pane', detail: null }));
        world.commands.answer('previewHandoff', () => Promise.resolve({ kind: 'refused', reason: 'unknown-pane', detail: null }));
        for (const argv of [DELIVER, ['handoff', '--print', '--from', 'pane-1']]) {
            const done = await runIn(world, argv);
            assert.deepEqual([done.code, done.seen.legacy, done.seen.err], [1, 0, [`tab-recap: 1 — ${english.handoff['refused.sourceUnavailable']}`]], argv.join(' '));
        }
    });
});

test('a handoff whose source is not the pane of the caller goes to the daemon with the tab of the caller, and an unknown tab is said', async () => {
    await inWorld(async (world) => {
        for (const argv of [['handoff', '--from', 'pane-9', '--to', 'pane-2'], ['handoff', '--print', '--from', 'pane-9']]) {
            const before = world.commands.callsOf('handoff').length + world.commands.callsOf('previewHandoff').length;
            const done = await runIn(world, argv);
            assert.deepEqual([done.seen.legacy, world.commands.callsOf('handoff').length + world.commands.callsOf('previewHandoff').length - before], [0, 1], argv.join(' '));
        }
        world.commands.answer('handoff', () => Promise.resolve({ kind: 'refused', reason: 'unknown-tab', detail: null }));
        world.commands.answer('previewHandoff', () => Promise.resolve({ kind: 'refused', reason: 'unknown-tab', detail: null }));
        for (const argv of [DELIVER, ['handoff', '--print', '--from', 'pane-1']]) {
            const done = await runIn(world, argv);
            assert.deepEqual([done.code, done.seen.legacy, done.seen.err], [1, 0, [`tab-recap: 1 — ${english.handoff['refused.sourceUnavailable']}`]], argv.join(' '));
        }
    });
    await inWorld(async (world) => {
        const done = await runIn(world, ['handoff', '--from', 'pane-1', '--to', 'pane-2'], { env: {} });
        assert.deepEqual([done.code, done.seen.legacy, done.seen.err.length, world.commands.callsOf('handoff').length], [1, 0, 1, 0]);
    });
});

test('handoff arguments the legacy parser refuses run the legacy path, which prints the usage and exits 2', async () => {
    await inWorld(async (world) => {
        for (const argv of [['handoff'], ['handoff', '--from', 'pane-1'], ['handoff', '--from', 'pane-1', '--to', 'pane-2', '--print', '--refresh']]) {
            const done = await runIn(world, argv);
            assert.deepEqual([done.seen.legacy, world.commands.callsOf('handoff').length], [1, 0], argv.join(' '));
        }
    });
});

const withModels = (world: ApiWorld): void => {
    world.commands.answer('settings', () => Promise.resolve({ kind: 'ok', value: { settings: [{ ...setting('model.claude', 'TAB_RECAP_MODEL_CLAUDE', 'haiku'), kind: 'choice', options: [text('haiku'), text('sonnet')] }], effectiveLocale: text('en') } }));
};

test('backend with a model outside the list of the daemon runs the legacy path and sends nothing', async () => {
    await inWorld(async (world) => {
        withModels(world);
        const done = await runIn(world, ['backend', 'claude', 'provider/other-model']);
        assert.deepEqual([done.code, done.seen.legacy, world.commands.callsOf('saveSettings').length], [7, 1, 0]);
    });
});

test('backend saves the harness and the model through the settings and prints the line of the legacy command', async () => {
    await inWorld(async (world) => {
        withModels(world);
        world.commands.answer('saveSettings', () => Promise.resolve({ kind: 'ok', value: { settings: [setting('harness', 'TAB_RECAP_BACKEND', 'claude'), setting('model.claude', 'TAB_RECAP_MODEL_CLAUDE', 'haiku')], effectiveLocale: text('en'), saved: [named('harness')], rejected: [], isRewriting: NO, isRestartNeeded: NO } }));
        const done = await runIn(world, ['backend', 'claude', 'haiku']);
        assert.deepEqual([done.code, done.seen.out], [0, [`tab-recap: ${english.backendNow(text('claude/haiku'))}`]]);
        assert.deepEqual([...sentOf(world)], [['harness', 'claude'], ['model.claude', 'haiku']]);
        const auto = await runIn(world, ['backend', 'auto']);
        assert.deepEqual(auto.seen.out, [`tab-recap: ${english.backendNow(text('auto'))}`]);
    });
});

test('backend: a bad choice or a model on auto runs the legacy path, and a rejected save exits 1', async () => {
    await inWorld(async (world) => {
        for (const argv of [['backend'], ['backend', 'bogus'], ['backend', 'auto', 'haiku'], ['backend', 'claude', '--note', 'x']]) {
            assert.equal((await runIn(world, argv)).seen.legacy, 1, argv.join(' '));
        }
        assert.equal(world.commands.callsOf('saveSettings').length, 0);
        world.commands.answer('saveSettings', () => Promise.resolve({ kind: 'ok', value: { settings: [], effectiveLocale: text('en'), saved: [], rejected: [{ id: text('harness'), why: 'locked' }], isRewriting: NO, isRestartNeeded: NO } }));
        const rejected = await runIn(world, ['backend', 'claude']);
        assert.deepEqual([rejected.code, rejected.seen.err], [1, ['tab-recap: 1 — harness locked']]);
    });
});

test('the desktop settings word reads the list and set saves the assignments, and exits 1 when one is rejected', async () => {
    await inWorld(async (world) => {
        const read = await runIn(world, ['settings'], { cli: 'desktop' });
        assert.deepEqual([read.code, read.seen.out], [0, [JSON.stringify({ locale: { setting: 'auto', effective: 'en' }, settings: [] })]]);
        const set = await runIn(world, ['settings', 'set', 'locale=es', 'effort=high'], { cli: 'desktop' });
        assert.equal(set.code, 0);
        assert.deepEqual([...sentOf(world)], [['locale', 'es'], ['effort', 'high']]);
        world.commands.answer('saveSettings', () => Promise.resolve({ kind: 'ok', value: { settings: [], effectiveLocale: text('en'), saved: [], rejected: [{ id: text('nope'), why: 'unknown' }], isRewriting: NO, isRestartNeeded: NO } }));
        assert.equal((await runIn(world, ['settings', 'set', 'nope=1'], { cli: 'desktop' })).code, 1);
        for (const argv of [['settings', 'set'], ['settings', 'set', 'novalue'], ['settings', 'bogus'], ['settings', '--help']]) {
            assert.equal((await runIn(world, argv, { cli: 'desktop' })).seen.legacy, 1, argv.join(' '));
        }
    });
});

const rule = (output: string): boolean => {
    const body = JSON.parse(output) as { settings?: unknown; locale?: { setting?: unknown; effective?: unknown } };
    return Array.isArray(body.settings) && typeof body.locale?.setting === 'string' && typeof body.locale.effective === 'string';
};

test('the settings output of the api path and of the previous path both pass the rule of the herdr-app mod', async () => {
    await inWorld(async (world) => {
        world.commands.answer('settings', () => Promise.resolve({ kind: 'ok', value: { settings: [{ ...setting('locale', 'TAB_RECAP_LOCALE', 'es'), isLocked: YES }], effectiveLocale: text('es') } }));
        world.commands.answer('saveSettings', () => Promise.resolve({ kind: 'ok', value: { settings: [setting('locale', 'TAB_RECAP_LOCALE', 'es')], effectiveLocale: text('es'), saved: [named('locale')], rejected: [], isRewriting: NO, isRestartNeeded: NO } }));
        const read = await runIn(world, ['settings'], { cli: 'desktop' });
        const set = await runIn(world, ['settings', 'set', 'locale=es'], { cli: 'desktop' });
        assert.deepEqual([rule(read.seen.out.join('')), rule(set.seen.out.join(''))], [true, true]);
        assert.deepEqual(JSON.parse(set.seen.out.join('')), { locale: { setting: 'es', effective: 'es' }, settings: [{ id: 'locale', env: 'TAB_RECAP_LOCALE', kind: 'choice', value: 'es', options: [] , locked: false }], saved: ['TAB_RECAP_LOCALE'], rejected: [] });
        assert.equal((JSON.parse(read.seen.out.join('')) as { settings: { locked: boolean }[] }).settings[0]?.locked, true);
    });
});

test('an older router that lacks the feature says the daemon must restart for compact and handoff, the local words run their local path, and a held lock says restarting', async () => {
    await inWorld(async (world) => {
        for (const [argv, cli] of [[['compact'], 'terminal'], [DELIVER, 'terminal']] as const) {
            const done = await runIn(world, argv, { cli });
            assert.deepEqual([done.code, done.seen.legacy, done.seen.err.length], [1, 0, 1], argv.join(' '));
            assert.match(done.seen.err[0] ?? '', /restart the daemon/u);
        }
        for (const [argv, cli] of [[['backend', 'claude'], 'terminal'], [['settings'], 'desktop']] as const) {
            const done = await runIn(world, argv, { cli });
            assert.deepEqual([done.code, done.seen.legacy], [7, 1], argv.join(' '));
        }
        assert.deepEqual(world.commands.calls, []);
    }, ['health']);
    await inWorld(async (world) => {
        const down = await runIn(world, ['compact'], { connected: false });
        assert.deepEqual([down.code, down.seen.legacy, down.seen.err], [1, 0, ['tab-recap: 1 — the daemon is not running']]);
        const handoff = await runIn(world, DELIVER, { connected: false });
        assert.deepEqual([handoff.code, handoff.seen.err], [1, ['tab-recap: 1 — the daemon is not running']]);
        for (const argv of [['compact'], DELIVER]) {
            const held = await runIn(world, argv, { connected: false, holder: true });
            assert.deepEqual([held.code, held.seen.legacy, held.seen.err], [1, 0, ['tab-recap: 1 — the daemon is restarting, try again']], argv.join(' '));
        }
        for (const [argv, cli] of [[['backend', 'claude'], 'terminal'], [['settings'], 'desktop']] as const) {
            assert.deepEqual([(await runIn(world, argv, { cli, connected: false })).seen.legacy], [1], argv.join(' '));
        }
    });
});

const takenView = (state: HandoffJson['state']): HandoffJson => ({ id: String(FAKE_HANDOFF_ID), tab: String(FAKE_TAB), from: String(FAKE_PANE), to: 'pane-2', state, outcome: state === 'interrupted' ? 'failed' : null, reason: state === 'interrupted' ? 'daemon-restarted' : null, createdAt: 1, updatedAt: 1, text: null, url: '' });

async function followedWith(getAnswers: readonly ('down' | 'taken' | 'interrupted')[], now: () => number): Promise<Run> {
    const seen: Seen = { out: [], err: [], legacy: 0 };
    const pauses: number[] = [];
    const queue = [...getAnswers];
    const stub: ApiClient = {
        call: <T>(id: string): Promise<ApiAnswer<T>> => {
            if (id === 'handoffs.create') {
                return Promise.resolve({ kind: 'ok', status: 202, body: takenView('taken') as T, requestId: '' });
            }
            const next = queue.shift() ?? 'down';
            return Promise.resolve(next === 'down' ? { kind: 'down', why: 'dropped' } : { kind: 'ok', status: 200, body: takenView(next) as T, requestId: '' });
        },
        health: () => Promise.resolve(null),
    };
    const health: HealthJson = { isOk: true, version: 1, plugin: '9.9.9', pid: 1, startedAt: 0, seq: 0, features: ['compactions', 'handoffs', 'settings'] };
    const io: FallbackIo = { err: (line) => { seen.err.push(line); }, connect: () => Promise.resolve({ client: stub, health }), plugin: () => '9.9.9' };
    const call: GroupCall = { cli: 'terminal', word: 'handoff', argv: DELIVER, io, legacy: () => { seen.legacy += 1; return Promise.resolve(7); } };
    const code = await runWork(call, { env: ENV, now, pause: (ms) => { pauses.push(ms); return Promise.resolve(); }, holder: () => Promise.resolve(false) });
    return { code, seen, pauses };
}

test('once the daemon took the handoff, a failed read is retried, and never reported as try again or not running', async () => {
    const ticks = { at: 0 };
    const clock = (): number => { ticks.at += 1000; return ticks.at; };
    const recovered = await followedWith(['down', 'interrupted'], clock);
    assert.deepEqual([recovered.code, recovered.seen.err.length, recovered.pauses.length], [1, 1, 1]);
    assert.ok(!recovered.seen.err.join('').includes('not running') && !recovered.seen.err.join('').includes('try again'));
    ticks.at = 0;
    const silent = await followedWith([], () => { ticks.at += 60_000; return ticks.at; });
    assert.deepEqual([silent.code, silent.seen.err, silent.seen.legacy], [1, [`tab-recap: 1 — ${english.handoff['failed.notAnsweredMayDeliver']}`], 0]);
});

test('a router that answers 404 not-found on a route of an older release says the daemon must restart, and only the offline backend word runs its local path', async () => {
    const stub: ApiClient = {
        call: <T>(): Promise<ApiAnswer<T>> => Promise.resolve({ kind: 'refused', status: 404, body: { code: 404001, error: 'not-found', message: 'not-found' }, requestId: '' }),
        health: () => Promise.resolve(null),
    };
    const health: HealthJson = { isOk: true, version: 1, plugin: '9.9.9', pid: 1, startedAt: 0, seq: 0, features: ['compactions', 'handoffs', 'settings'] };
    for (const argv of [['compact'], DELIVER, ['backend', 'claude']]) {
        const seen: Seen = { out: [], err: [], legacy: 0 };
        const io: FallbackIo = { err: (line) => { seen.err.push(line); }, connect: () => Promise.resolve({ client: stub, health }), plugin: () => '3.21.0' };
        const call: GroupCall = { cli: 'terminal', word: argv[0] ?? '', argv, io, legacy: () => { seen.legacy += 1; return Promise.resolve(7); } };
        const code = await runWork(call, { env: ENV, now: () => 0, pause: () => Promise.resolve(), holder: () => Promise.resolve(false) });
        const local = argv[0] === 'backend';
        assert.deepEqual([code, seen.legacy], local ? [7, 1] : [1, 0], argv.join(' '));
        assert.equal(seen.err.length, local ? 0 : 1, argv.join(' '));
    }
});
