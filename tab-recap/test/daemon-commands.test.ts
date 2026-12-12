import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { instant, must, parseDirectory, parseNonEmptyText, parseText, textOf, type Directory, type NonEmptyText, type Text } from '@stateforge-labs/session-ledger';
import type { CompactTarget } from '@stateforge-labs/session-ledger';
import type { Store } from '#src/adapters/db/database.ts';
import type { CommandDeps } from '#src/daemon/commands/deps.ts';
import { daemonCommands } from '#src/daemon/commands/index.ts';
import type { DaemonCore, Wired } from '#src/daemon/wired.ts';
import type { ErrorWord } from '#src/wire/api/index.ts';
import { newIdOf } from '#src/daemon/wired.ts';
import type { CommandResult, DaemonApiPort } from '#src/ports/daemon-commands.ts';
import type { CompactAsk, HandoffAskRecord } from '#src/ports/requests.ts';
import { emptyBoard, type Board } from '#src/recap/domain/board.ts';
import { NO, YES } from '#src/recap/domain/gui-tab-parts.ts';
import { LaneClaims } from '#src/recap/application/lane-claims.ts';
import { laneFrom } from '#src/recap/domain/lane.ts';
import { parsePid, type Pid } from '#src/recap/domain/pid.ts';
import { cursor, memoryStore, recordOps, storeRead } from '#test/db/support.ts';
import { add } from '#test/desktop-engine-world.ts';
import { overlay } from '#test/support/env-overlay.ts';
import { paneId, tabId } from '#test/support/ids.ts';
import { boardSeeded, seenLane } from '#test/support/seen.ts';
import { viewRecord } from '#test/support/tab-view-records.ts';
import { paneIdOf } from '#src/recap/domain/ids.ts';
import type { Observation } from '#src/recap/domain/fold.ts';
import { usdOf } from '@stateforge-labs/session-ledger';

const TAB = tabId('w1:t1');
const PANE = paneId('w1:p1');
const SECOND = paneId('w1:p2');
const SELF = must(parsePid(process.pid));
const AT = instant(1_700_000_000_000);
const lane = (pane: string): ReturnType<typeof laneFrom> => laneFrom(seenLane({ paneId: pane, tabId: 'w1:t1', workspaceId: 'w1', agent: 'claude', status: 'idle' }));
const text = (value: string): Text => must(parseText(value));
const named = (value: string): NonEmptyText => must(parseNonEmptyText(value));

interface Pushed { readonly host: string; readonly observation: Observation }

interface Rig {
    readonly port: DaemonApiPort;
    readonly store: Store;
    readonly pushed: Pushed[];
    readonly runs: CompactAsk[];
    readonly curated: string[];
    readonly taken: HandoffAskRecord[];
    readonly noted: string[];
    readonly typed: string[];
    readonly lines: string[];
    readonly flags: { curateFails: boolean; blocked: boolean; stop: string };
}

interface RigOptions { readonly compactNote?: 'ask' | 'skip'; readonly owner?: 'desktop' | 'terminal'; readonly lanes?: readonly string[]; readonly dir?: Directory; readonly self?: Pid; readonly target?: CompactTarget; readonly focused?: string; readonly newId?: string }

function rigOf(options: RigOptions = {}): Rig {
    const store = memoryStore();
    const lanes = options.lanes ?? ['w1:p1', 'w1:p2'];
    const pushed: Pushed[] = [];
    const runs: CompactAsk[] = [];
    const curated: string[] = [];
    const taken: HandoffAskRecord[] = [];
    const noted: string[] = [];
    const typed: string[] = [];
    const lines: string[] = [];
    const flags = { curateFails: false, blocked: false, stop: 'serving' };
    recordOps(store, { scope: TAB, at: instant(Date.now() - 60_000), cause: 'requested', backend: textOf('claude'), language: textOf('en'), costUsd: usdOf(0), error: null, sessions: [cursor('w1:p1')], tasks: [{ id: textOf('t1'), name: textOf('Login'), sessions: [paneIdOf('w1:p1')] }], ops: [{ task: textOf('t1'), ops: [add('needs', 'Which database do we use?')] }] });
    store.views.writeTab(viewRecord({ tab: 'w1:t1', column: null, at: Date.now(), lanes: lanes.map((pane) => ({ pane, agent: 'claude', status: 'idle', title: 'login', cwd: '/repo' })) }));
    if (options.owner !== undefined) { store.tabHosts.claim(TAB, options.owner); }
    const board: Board = { ...emptyBoard(), seeded: boardSeeded(true), lanes: new Map(lanes.map((pane) => [paneId(pane), lane(pane)])) };
    const held = new Map<string, Map<Text, Text | null>>();
    const wired = {
        store, storeHost: 'terminal',
        router: { current: board, pushTo: (host: string, observation: Observation): void => { pushed.push({ host, observation }); } },
        claims: new LaneClaims(),
        compaction: { run: (ask: CompactAsk): Promise<void> => { runs.push(ask); return Promise.resolve(); } },
        engine: { curate: (scope: string): Promise<void> => { if (flags.curateFails) { return Promise.reject(new Error('curator down')); } curated.push(scope); return Promise.resolve(); } },
        handoffs: { take: (rows: readonly HandoffAskRecord[]): Promise<void> => { taken.push(...rows); return Promise.resolve(); } },
        hosts: { names: (): readonly string[] => ['terminal', 'desktop'], states: (): ReadonlyMap<string, string> => new Map([['terminal', 'connected'], ['desktop', 'off']]), start: (host: string): Promise<void> => { flags.stop = `start ${host}`; return Promise.resolve(); }, stop: (host: string): Promise<void> => { flags.stop = `stop ${host}`; return Promise.resolve(); } },
        fleet: {
            agents: () => ({ askNote: (tab: string): Promise<{ kind: 'done' }> => { noted.push(tab); return Promise.resolve({ kind: 'done' }); }, prompt: (pane: string, line: string): Promise<{ kind: 'sent' | 'blocked' }> => { typed.push(`${pane}: ${line}`); return Promise.resolve({ kind: flags.blocked ? 'blocked' : 'sent' }); } }),
            layout: (): Promise<{ focused: string }> => Promise.resolve({ focused: options.focused ?? 'w1:p1' }),
            report: (pane: string, tokens: ReadonlyMap<Text, Text | null>): Promise<{ kind: 'done' }> => { const current = held.get(pane) ?? new Map<Text, Text | null>(); tokens.forEach((value, name) => { if (value === null) { current.delete(name); } else { current.set(name, value); } }); held.set(pane, current); return Promise.resolve({ kind: 'done' }); },
            read: (pane: string): Promise<{ kind: 'tokens'; tokens: ReadonlyMap<Text, Text | null> }> => Promise.resolve({ kind: 'tokens', tokens: held.get(pane) ?? new Map() }),
        },
    } as unknown as Wired;
    const dir = options.dir ?? must(parseDirectory(mkdtempSync(join(tmpdir(), 'cmd-'))));
    const daemon = { log: (line: Text): void => { lines.push(line); }, deps: { self: options.self ?? SELF, startedAt: AT, timers: { sleep: (): Promise<void> => Promise.resolve() }, config: { settingReader: () => (): undefined => undefined, loadSettings: () => ({ compactNote: options.compactNote ?? 'skip', compaction: { target: options.target ?? { kind: 'focused' } } }), stateDirectory: (): Directory => dir } } } as unknown as DaemonCore;
    const deps: CommandDeps = { wired: () => wired, daemon, bus: { publish: () => undefined, changed: () => undefined } as never, newId: options.newId === undefined ? newIdOf : () => must(parseNonEmptyText(options.newId ?? 'x')), now: () => AT, log: (line) => { lines.push(line); } };
    return { port: daemonCommands(deps), store, pushed, runs, curated, taken, noted, typed, lines, flags };
}

function valueOf<T, R extends ErrorWord>(answered: CommandResult<T, R>): T {
    if (answered.kind !== 'ok') { throw new Error(`the command answered ${answered.kind}`); }
    return answered.value;
}

const apiOf = (answer: Text | undefined): string => (/^api:[0-9a-f]{12}$/u.test(String(answer)) ? 'api' : String(answer));

const byText = (left: string, right: string): number => left.localeCompare(right);

describe('refresh', () => {
    test('queues the refresh on the host that owns the tab and writes no row', async () => {
        const rig = rigOf({ owner: 'desktop' });
        const answered = await rig.port.refresh(TAB);
        assert.deepEqual(answered, { kind: 'ok', value: { tab: TAB, host: 'desktop', isQueued: YES } });
        assert.deepEqual(rig.pushed, [{ host: 'desktop', observation: { kind: 'requested', tab: TAB } }]);
        assert.deepEqual(rig.store.requests.takeRequests(), []);
    });

    test('a tab with no owner goes to the store host', async () => {
        const rig = rigOf();
        await rig.port.refresh(TAB);
        assert.equal(rig.pushed[0]?.host, 'terminal');
    });

    test('an unknown tab is refused and nothing is pushed', async () => {
        const rig = rigOf();
        assert.deepEqual(await rig.port.refresh(tabId('w9:t9')), { kind: 'refused', reason: 'unknown-tab', detail: null });
        assert.deepEqual(rig.pushed, []);
    });
});

describe('toggleColumn', () => {
    test('one tab toggles to the terminal host, all toggles every column, an unknown tab is refused', async () => {
        const rig = rigOf();
        const one = await rig.port.toggleColumn(TAB);
        assert.equal(one.kind === 'ok' && one.value.tab, TAB);
        assert.equal(one.kind === 'ok' && one.value.isColumnHidden, YES);
        const all = await rig.port.toggleColumn('all');
        assert.equal(all.kind === 'ok' && all.value.tab, null);
        assert.deepEqual(rig.pushed.map((each) => each.observation), [{ kind: 'visibility', target: { tab: TAB }, hidden: 'toggle' }, { kind: 'visibility', target: 'all', hidden: 'toggle' }]);
        assert.deepEqual(await rig.port.toggleColumn(tabId('w9:t9')), { kind: 'refused', reason: 'unknown-tab', detail: null });
        assert.deepEqual(rig.store.requests.takeVisibility(), []);
    });
});

describe('compact', () => {
    test('one pane: one id minted by newId, passed as the api answer, and no row', async () => {
        const rig = rigOf();
        const answered = await rig.port.compact({ tab: TAB, pane: PANE, note: text('keep the schema'), origin: 'operator' });
        const views = valueOf(answered).compactions;
        assert.equal(views.length, 1);
        assert.deepEqual(rig.runs.map((run) => [run.tab, run.pane, run.note, run.origin, apiOf(run.answer)]), [[TAB, PANE, 'keep the schema', 'operator', 'api']]);
        assert.deepEqual([views[0]?.stage, views[0]?.pane, valueOf(answered).isAskingNote], ['queued', PANE, NO]);
        assert.deepEqual(rig.store.requests.takeCompactions(), []);
    });

    test('no pane, target focused: only the focused lane gets a run, named, with its own id', async () => {
        const rig = rigOf({ focused: 'w1:p2' });
        const answered = await rig.port.compact({ tab: TAB, pane: null, note: text(''), origin: 'operator' });
        const views = valueOf(answered).compactions;
        assert.deepEqual(views.map((view) => view.pane), [SECOND]);
        assert.deepEqual(rig.runs.map((run) => [run.pane, apiOf(run.answer)]), [[SECOND, 'api']]);
    });

    test('no pane, target all: every lane gets a run, named, and each has its own id', async () => {
        const rig = rigOf({ target: { kind: 'all' } });
        const answered = await rig.port.compact({ tab: TAB, pane: null, note: text(''), origin: 'operator' });
        const views = valueOf(answered).compactions;
        assert.deepEqual(views.map((view) => view.pane).toSorted(byText), [PANE, SECOND]);
        assert.equal(new Set(views.map((view) => view.id)).size, 2);
        assert.deepEqual(rig.runs.map((run) => String(run.pane)).toSorted(byText), [PANE, SECOND]);
        assert.deepEqual(rig.runs.map((run) => String(run.answer).startsWith('api:')), [true, true]);
    });

    test('no pane, and the target setting reaches no lane: Compaction.run still gets the ask with no pane, so the operator is told', async () => {
        const rig = rigOf({ focused: 'w1:zz' });
        const answered = await rig.port.compact({ tab: TAB, pane: null, note: text(''), origin: 'operator' });
        assert.deepEqual(valueOf(answered).compactions, []);
        assert.deepEqual(rig.runs.map((run) => [run.pane, run.origin]), [[null, 'operator']]);
    });

    test('no pane, and the tab has no lane: Compaction.run still gets the ask with no pane', async () => {
        const rig = rigOf({ lanes: [] });
        const answered = await rig.port.compact({ tab: TAB, pane: null, note: text(''), origin: 'operator' });
        assert.deepEqual(valueOf(answered).compactions, []);
        assert.deepEqual(rig.runs.map((run) => run.pane), [null]);
    });

    test('an auto compaction with a 400-character note reaches Compaction.run, and a request one with an unlisted pane too', async () => {
        const rig = rigOf();
        const long = text('n'.repeat(400));
        assert.equal((await rig.port.compact({ tab: TAB, pane: PANE, note: long, origin: 'auto' })).kind, 'ok');
        assert.equal((await rig.port.compact({ tab: TAB, pane: PANE, note: null, origin: 'request' })).kind, 'ok');
        assert.deepEqual(rig.runs.map((run) => [run.origin, run.note?.length ?? null]), [['auto', 400], ['request', null]]);
        const refused = await rig.port.compact({ tab: TAB, pane: PANE, note: long, origin: 'operator' });
        assert.deepEqual(refused.kind === 'refused' && refused.reason, 'note-too-long');
    });

    test('a named pane is compacted alone whatever the target setting says', async () => {
        const rig = rigOf({ target: { kind: 'all' } });
        const answered = await rig.port.compact({ tab: TAB, pane: SECOND, note: text(''), origin: 'operator' });
        assert.deepEqual(valueOf(answered).compactions.map((view) => view.pane), [SECOND]);
        assert.deepEqual(rig.runs.map((run) => run.pane), [SECOND]);
    });

    test('an operator compaction with no note opens the note popup when the setting asks, and starts nothing', async () => {
        const rig = rigOf({ compactNote: 'ask' });
        const asked = await rig.port.compact({ tab: TAB, pane: null, note: null, origin: 'operator' });
        assert.deepEqual(asked.kind === 'ok' && [asked.value.isAskingNote, asked.value.compactions.length], [YES, 0]);
        assert.deepEqual([rig.noted, rig.runs], [[TAB], []]);
        const auto = await rig.port.compact({ tab: TAB, pane: PANE, note: null, origin: 'auto' });
        assert.equal(auto.kind === 'ok' && auto.value.isAskingNote, NO);
        assert.equal(rig.runs.length, 1);
    });

    test('refusals: note too long, unknown tab, unknown pane, a pane that is no lane', async () => {
        const rig = rigOf({ lanes: ['w1:p1'] });
        const refused = async (ask: Parameters<DaemonApiPort['compact']>[0]): Promise<string | null> => { const answered = await rig.port.compact(ask); return answered.kind === 'refused' ? answered.reason : null; };
        assert.equal(await refused({ tab: TAB, pane: PANE, note: text('x'.repeat(281)), origin: 'operator' }), 'note-too-long');
        assert.equal(await refused({ tab: TAB, pane: null, note: text('x'.repeat(281)), origin: 'operator' }), 'note-too-long');
        assert.equal(await refused({ tab: tabId('w9:t9'), pane: null, note: null, origin: 'operator' }), 'unknown-tab');
        assert.equal(await refused({ tab: TAB, pane: paneId('w9:p9'), note: text(''), origin: 'operator' }), 'unknown-pane');
        assert.deepEqual(rig.runs, []);
    });
});

describe('curate', () => {
    test('runs the curator for the tab, refuses an unknown tab, and answers unknown when the curator throws', async () => {
        const rig = rigOf();
        assert.deepEqual(await rig.port.curate(TAB, 'force-held-run'), { kind: 'ok', value: { tab: TAB, outcome: 'ran' } });
        assert.deepEqual(rig.curated, [TAB]);
        assert.deepEqual(await rig.port.curate(tabId('w9:t9'), 'facts-on-hand'), { kind: 'refused', reason: 'unknown-tab', detail: null });
        rig.flags.curateFails = true;
        assert.equal((await rig.port.curate(TAB, 'facts-on-hand')).kind, 'unknown');
        assert.deepEqual(rig.store.requests.takeCurations(), []);
    });
});

describe('handoff', () => {
    test('the row id comes from deps.newId', async () => {
        const rig = rigOf({ newId: '01890a5d-ac96-774b-bcce-b302099a8057' });
        await rig.port.handoff({ tab: TAB, from: PANE, to: SECOND, note: null, isRefreshFirst: NO, closed: null });
        assert.match(String(rig.taken[0]?.id), /^hnd_/u);
        const again = rigOf({ newId: '01890a5d-ac96-774b-bcce-b302099a8057' });
        await again.port.handoff({ tab: TAB, from: PANE, to: SECOND, note: null, isRefreshFirst: NO, closed: null });
        assert.equal(again.taken[0]?.id, rig.taken[0]?.id);
    });

    test('hands the runner a row without writing one, and answers the handoff taken', async () => {
        const rig = rigOf();
        const answered = await rig.port.handoff({ tab: TAB, from: PANE, to: SECOND, note: text('go on'), isRefreshFirst: YES, closed: null });
        const handed = valueOf(answered);
        assert.deepEqual(rig.taken.map((row) => [row.tab, row.pane, row.toPane, row.refresh, row.note, row.source.kind]), [[TAB, PANE, SECOND, 'refresh-first', 'go on', 'live']]);
        assert.equal(handed.id, rig.taken[0]?.id);
        assert.deepEqual(rig.store.requests.takeHandoffs(), []);
    });

    test('refusals: unknown tab, unknown pane, note too long', async () => {
        const rig = rigOf();
        const ask: Parameters<DaemonApiPort['handoff']>[0] = { tab: TAB, from: PANE, to: SECOND, note: null, isRefreshFirst: NO, closed: null };
        const reason = async (over: Partial<typeof ask>): Promise<string | null> => { const answered = await rig.port.handoff({ ...ask, ...over }); return answered.kind === 'refused' ? answered.reason : null; };
        assert.equal(await reason({ tab: tabId('w9:t9') }), 'unknown-tab');
        assert.equal(await reason({ to: paneId('w9:p9') }), 'unknown-pane');
        assert.equal(await reason({ note: text('x'.repeat(281)) }), 'note-too-long');
        assert.deepEqual(rig.taken, []);
    });
});


const needOf = (rig: Rig): NonEmptyText => named(String(storeRead(rig.store.ledger.allOf({ scope: TAB, key: textOf('t1') }))[0]?.id));

describe('needs', () => {

    test('answerNeed closes the open need once, then refuses it', async () => {
        const rig = rigOf();
        const need = needOf(rig);
        const first = await rig.port.answerNeed(TAB, need);
        assert.deepEqual(first, { kind: 'ok', value: { id: need, tab: TAB, isOpen: NO } });
        assert.deepEqual(await rig.port.answerNeed(TAB, need), { kind: 'refused', reason: 'not-open', detail: null });
        assert.deepEqual(await rig.port.answerNeed(TAB, named('nope')), { kind: 'refused', reason: 'unknown-need', detail: null });
        assert.deepEqual(await rig.port.answerNeed(tabId('w9:t9'), need), { kind: 'refused', reason: 'unknown-tab', detail: null });
    });

    test('replyToNeed types the text on a desktop tab and answers the need; each refusal has its word', async () => {
        const rig = rigOf({ owner: 'desktop' });
        const need = needOf(rig);
        const ask = { tab: TAB, need, pane: PANE, text: text('use postgres') };
        const word = async (over: Partial<typeof ask>): Promise<string> => { const answered = await rig.port.replyToNeed({ ...ask, ...over }); return answered.kind === 'refused' ? answered.reason : answered.kind; };
        assert.equal(await word({ text: text('  ') }), 'empty-reply');
        assert.equal(await word({ text: text('x'.repeat(4000)) }), 'reply-too-long');
        assert.equal(await word({ pane: paneId('w9:p9') }), 'unknown-pane');
        assert.equal(await word({ need: named('nope') }), 'unknown-need');
        assert.equal(await word({ tab: tabId('w9:t9') }), 'unknown-tab');
        rig.flags.blocked = true;
        assert.equal(await word({}), 'blocked');
        rig.flags.blocked = false;
        assert.deepEqual(await rig.port.replyToNeed(ask), { kind: 'ok', value: { id: need, tab: TAB, isOpen: NO } });
        assert.deepEqual(rig.typed, ['w1:p1: use postgres', 'w1:p1: use postgres']);
        assert.equal(await word({}), 'not-open');
    });

    test('a tab the terminal host owns is unsupported for replies', async () => {
        const rig = rigOf({ owner: 'terminal' });
        const answered = await rig.port.replyToNeed({ tab: TAB, need: needOf(rig), pane: PANE, text: text('hi') });
        assert.deepEqual(answered, { kind: 'refused', reason: 'unsupported', detail: null });
        assert.deepEqual(rig.typed, []);
    });
});

describe('settings, hosts and restart', () => {
    test('saveSettings writes config.env and answers what it saved and rejected', async () => {
        const root = mkdtempSync(join(tmpdir(), 'cmd-settings-'));
        const restore = overlay({ HERDR_PLUGIN_CONFIG_DIR: join(root, 'config'), TAB_RECAP_STATE: join(root, 'state'), XDG_CONFIG_HOME: join(root, 'xdg') });
        try {
            const rig = rigOf();
            const answered = await rig.port.saveSettings(new Map([[named('gitNote'), text('off')], [named('nonsense'), text('x')]]));
            const view = valueOf(answered);
            assert.deepEqual(view.saved.map(String), ['TAB_RECAP_GIT_NOTE']);
            assert.deepEqual(view.rejected.map((each) => [each.id, each.why]), [['nonsense', 'unknown']]);
            assert.equal(view.settings.find((each) => each.id === 'gitNote')?.value, 'off');
            assert.match(readFileSync(join(root, 'config', 'config.env'), 'utf8'), /TAB_RECAP_GIT_NOTE=off/u);
        } finally {
            restore();
        }
    });

    test('changeHost switches a host live, refuses an unknown host and a change that says nothing', async () => {
        const rig = rigOf();
        const off = await rig.port.changeHost('terminal', { isOn: NO, socket: null });
        assert.equal(off.kind === 'ok' && off.value.id, 'terminal');
        assert.equal(rig.flags.stop, 'stop terminal');
        await rig.port.changeHost('desktop', { isOn: YES, socket: null });
        assert.equal(rig.flags.stop, 'start desktop');
        assert.deepEqual(await rig.port.changeHost('terminal', { isOn: null, socket: null }), { kind: 'refused', reason: 'validation', detail: null });
    });

    test('restart marks the stop as asked and signals the daemon, which then reports stopping', async () => {
        const dir = must(parseDirectory(mkdtempSync(join(tmpdir(), 'cmd-restart-'))));
        const signals: string[] = [];
        const listener = (signal: NodeJS.Signals): void => { signals.push(signal); };
        process.on('SIGTERM', listener);
        try {
            const answered = await rigOf({ dir }).port.restart();
            await new Promise<void>((resolve) => { setImmediate(resolve); });
            assert.equal(answered.kind === 'ok' && answered.value.state, 'stopping');
            assert.deepEqual(signals, ['SIGTERM']);
            assert.match(readFileSync(join(dir, 'daemon.stopping'), 'utf8'), new RegExp(String(SELF), 'u'));
        } finally {
            process.off('SIGTERM', listener);
        }
    });

    test('restart answers unknown when the daemon process is gone', async () => {
        const gone = must(parsePid(4_194_390));
        assert.equal((await rigOf({ self: gone }).port.restart()).kind, 'unknown');
    });
});
