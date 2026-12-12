import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { instant, must, parseText, textOf, type Instant } from '@stateforge-labs/session-ledger';
import { wireAutocompact, bindAutocompact } from '#src/daemon/autocompact.ts';
import type { Settings } from '#src/daemon/config.ts';
import { daemonCommands } from '#src/daemon/commands/index.ts';
import { newIdOf, type DaemonCore, type Wired } from '#src/daemon/wired.ts';
import { runIntent, type Connection, type IntentParts } from '#src/daemon/view/intents.ts';
import type { Fleet } from '#test/fakes/compaction-fleet.ts';
import { compacted, compactionFlow, typingFleet } from '#test/fakes/compaction-fleet.ts';
import { FAKE_TAB, fakeDaemonCommands } from '#test/fakes/daemon-commands.ts';
import { MemoryAskLedger } from '#test/fakes/ask-ledger.ts';
import { RecordingTokens } from '#test/fakes/lane-tokens.ts';
import { askOf, stageOf, wireOf } from '#test/fakes/wire-tokens.ts';
import { policyOf, tuningOf } from '#test/fakes/settings-readers.ts';
import { decidedOf, textOf as deciderText } from '#test/fakes/decider-fixtures.ts';
import { registryWith } from '#test/fakes/transcript-registry.ts';
import { SAFE, candidateFor } from '#test/autocompact-world.ts';
import { SESSION_X, TERMINAL_LANE, askOf as scopeAsk, scopeWorld, scopesOn } from '#test/unify/scope-world.ts';
import { startRig, call, publishIndex } from '#test/desktop-api-support.ts';
import { daemonHarness } from '#test/support/daemon-harness.ts';
import { agentKind, paneId, tabId } from '#test/support/ids.ts';
import { boardSeeded } from '#test/support/seen.ts';
import { databaseFile, openStoreAt } from '#src/adapters/db/database.ts';
import { DesktopEngine } from '#src/adapters/desktop/engine.ts';
import { apiLinkOf } from '#src/adapters/desktop/frontend.ts';
import { DaemonBus } from '#src/adapters/api/bus.ts';
import { ExpandedModel, type ExpandedDeps } from '#src/recap/application/expanded-view.ts';
import { CompactRequestQueue } from '#src/recap/application/compact-requests.ts';
import { COMPACT_EXCHANGE } from '#src/recap/domain/compact-request.ts';
import { emptyBoard, type Board } from '#src/recap/domain/board.ts';
import { laneFrom } from '#src/recap/domain/lane.ts';
import type { Presence } from '#src/recap/domain/presence.ts';
import { parseDirectory } from '@stateforge-labs/session-ledger';
import { seenLane } from '#test/support/seen.ts';
import { blankRecap, runningOf, sourcePathOf, type DeciderPort, type LegacySessionReader as SessionReader } from '@stateforge-labs/session-ledger';
import { LaneClaims } from '#src/recap/application/lane-claims.ts';
import type { LaneContexts } from '#src/recap/application/lane-contexts.ts';
import type { LaneRecent } from '#src/recap/application/lane-recent.ts';
import type { Informer } from '#src/recap/application/informer.ts';
import type { TabRecaps } from '#src/engine/tab-recaps.ts';
import { cursor, memoryStore, seed } from '#test/db/support.ts';
import { fact } from '#test/fakes/fact-at.ts';
import { MemoryLedger } from '#test/fakes/memory-ledger.ts';
import { NOW } from '#test/fakes/expanded-fixture.ts';
import { paneIdOf } from '#src/recap/domain/ids.ts';
import { countOf } from '@stateforge-labs/session-ledger';
import { viewRecord } from '#test/support/tab-view-records.ts';
import { toolName } from '@stateforge-labs/herdr-sdk/pane-tokens';
import { rid } from '#test/fakes/ask-ledger.ts';
import { requestRows } from '#test/support/request-rows.ts';

const settle = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });
const TAB_PATH = `/v1/tabs/${encodeURIComponent('w1:t1')}`;

describe('the legacy Desktop API routes', () => {
    test('refresh reaches the refresh command and adds no request row', async () => {
        const commands = fakeDaemonCommands();
        const rig = await startRig({ commands });
        try {
            publishIndex(rig, ['w1:t1']);
            const reply = await call(rig, 'POST', `${TAB_PATH}/refresh`);
            assert.equal(reply.status, 202);
            assert.deepEqual(commands.callsOf('refresh').map((each) => each.args), [['w1:t1']]);
            assert.deepEqual(rig.asked, []);
        } finally {
            rig.api.close();
        }
    });

    test('compact reaches the compact command with the operator origin and adds no row; a refusal keeps its status', async () => {
        const commands = fakeDaemonCommands();
        const rig = await startRig({ commands });
        try {
            publishIndex(rig, ['w1:t1']);
            const reply = await call(rig, 'POST', `${TAB_PATH}/compact?pane=w1%3Ap1&note=keep`);
            assert.equal(reply.status, 202);
            assert.deepEqual(commands.callsOf('compact').map((each) => each.args), [[{ tab: 'w1:t1', pane: 'w1:p1', note: 'keep', origin: 'operator', keepsUnsupported: 'yes' }]]);
            assert.deepEqual(rig.asked, []);
            commands.answer('compact', () => Promise.resolve({ kind: 'refused', reason: 'unknown-pane', detail: null }));
            assert.equal((await call(rig, 'POST', `${TAB_PATH}/compact?pane=w1%3Ap1`)).status, 404);
            commands.answer('compact', () => Promise.resolve({ kind: 'refused', reason: 'note-too-long', detail: null }));
            assert.equal((await call(rig, 'POST', `${TAB_PATH}/compact?pane=w1%3Ap1`)).status, 400);
            assert.equal((await call(rig, 'POST', `${TAB_PATH}/compact`)).status, 400);
        } finally {
            rig.api.close();
        }
    });

    test('with no commands handed to the API the refresh route keeps its old row path', async () => {
        const rig = await startRig();
        try {
            publishIndex(rig, ['w1:t1']);
            assert.equal((await call(rig, 'POST', `${TAB_PATH}/refresh`)).status, 202);
            assert.deepEqual(rig.asked, ['w1:t1']);
        } finally {
            rig.api.close();
        }
    });
});

function intentsOf(hidden: Presence = 'absent'): { sink: ReturnType<typeof runIntent>; commands: ReturnType<typeof fakeDaemonCommands>; seen: string[] } {
    const commands = fakeDaemonCommands();
    const seen: string[] = [];
    const parts: IntentParts = {
        commands: () => commands,
        isHidden: (): Presence => hidden,
        observe: (observation) => { seen.push(`observe ${observation.kind}`); },
        show: () => Promise.resolve({ kind: 'done' }),
        compact: { askNote: () => { seen.push('askNote'); return Promise.resolve({ kind: 'done' }); }, queue: () => { seen.push('queue'); return { kind: 'done' }; } },
        compactNote: () => 'ask',
        launch: () => undefined,
        log: (line) => { seen.push(`log ${line}`); },
    };
    return { sink: runIntent(parts), commands, seen };
}
const connection = (role: Connection['role']): Connection => ({ role, tab: FAKE_TAB, close: () => undefined });


describe('the view pane intents', () => {
    test('refresh, hide and compact call their commands with no timer tick, and the old paths stay unused', async () => {
        const { sink, commands, seen } = intentsOf();
        sink({ kind: 'refresh' }, connection('column'));
        sink({ kind: 'hide' }, connection('column'));
        sink({ kind: 'compact' }, connection('column'));
        await settle();
        assert.deepEqual(commands.calls.map((each) => each.name), ['refresh', 'toggleColumn', 'compact']);
        assert.deepEqual(commands.callsOf('compact').map((each) => each.args), [[{ tab: FAKE_TAB, pane: null, note: null, origin: 'operator' }]]);
        assert.deepEqual(seen, []);
    });

    test('hide does not call toggleColumn while the tab is already hidden', async () => {
        const { sink, commands, seen } = intentsOf('present');
        sink({ kind: 'hide' }, connection('column'));
        await settle();
        assert.deepEqual([commands.calls.length, seen], [0, []]);
    });

    test('a refused command is logged and does not throw', async () => {
        const { sink, commands, seen } = intentsOf();
        commands.answer('refresh', () => Promise.resolve({ kind: 'refused', reason: 'unknown-tab', detail: null }));
        sink({ kind: 'refresh' }, connection('column'));
        await settle();
        assert.deepEqual(seen, ['log refresh: not-found']);
    });
});

describe('autocompact', () => {
    test('a safe point starts the compaction through the command with origin auto and adds no row', async () => {
        const world = scopeWorld(scopesOn({ name: 'callers-autocompact' }));
        try {
            world.store.db.prepare('INSERT OR IGNORE INTO tab (id, first_seen, last_seen) VALUES (?, 1, 1)').run(TERMINAL_LANE.tab);
            const lane = world.lane(TERMINAL_LANE);
            world.say(SESSION_X, scopeAsk('decide', 2));
            await world.turn(TERMINAL_LANE, [lane]);
            const decider: DeciderPort = { label: deciderText('fake'), ask: () => Promise.resolve(decidedOf(SAFE)) };
            const reader: SessionReader = { agent: agentKind('claude'), locate: () => Promise.resolve({ kind: 'located', source: sourcePathOf('transcript') }), read: () => Promise.reject(new Error('unused')), latestPrompt: () => Promise.reject(new Error('unused')), inFlight: { kind: 'supported', split: { kind: 'foreground-only', why: 'codex-cells' }, read: () => Promise.resolve({ kind: 'in-flight', count: runningOf(0), background: [] }) } };
            const watch = wireAutocompact({
                config: (): Settings => ({ autocompact: { ...policyOf(() => undefined), mode: 'on' }, tuning: tuningOf(() => undefined) }) as unknown as Settings,
                awaiting: () => Promise.resolve({ kind: 'clear' }), store: world.store, claims: new LaneClaims(), transcripts: registryWith({ claude: reader }),
                contexts: { of: () => ({ tokens: 620_000, window: 1_000_000, source: 'observed' }) } as unknown as LaneContexts,
                recent: { of: () => Promise.resolve([]) } as unknown as LaneRecent,
                recaps: { refresh: (): Promise<void> => Promise.resolve(), flush: (): Promise<void> => Promise.resolve() } satisfies Pick<TabRecaps, 'refresh' | 'flush'>,
                informer: { current: { ...emptyBoard(), lanes: new Map([[lane.pane, lane]]) } } as unknown as Informer, decider: () => decider,
                events: { lane: () => undefined, inWorkspace: () => undefined }, log: () => undefined,
            });
            const commands = fakeDaemonCommands();
            bindAutocompact(watch, commands);
            await watch.consider(candidateFor(lane));
            await settle();
            assert.deepEqual(commands.callsOf('compact').map((each) => (each.args[0] as { origin: string }).origin), ['auto']);
            assert.deepEqual(requestRows(world.store).compactions(), []);
        } finally {
            world.done();
        }
    });
});

describe('the pane-token compaction exchange', () => {
    const lane = laneFrom(seenLane({ paneId: 'w1:p1', tabId: 'w1:t1', workspaceId: 'w1', agent: 'claude', status: 'idle' }));
    const board = (): Board => ({ ...emptyBoard(), seeded: boardSeeded(true), lanes: new Map([[lane.pane, lane]]) });

    function queueOf(): { queue: CompactRequestQueue; commands: ReturnType<typeof fakeDaemonCommands>; tokens: RecordingTokens; rows: unknown[]; asks: MemoryAskLedger } {
        const asks = new MemoryAskLedger();
        const tokens = new RecordingTokens();
        const rows: unknown[] = [];
        const queue = new CompactRequestQueue({ enabled: (): Presence => 'present', board, requests: { requestCompact: (row): void => { rows.push(row); } }, asks, tokens, now: (): Instant => instant(1000), log: (): void => undefined });
        const commands = fakeDaemonCommands();
        queue.useCommands(commands);
        return { queue, commands, tokens, rows, asks };
    }

    test('a request reaches the compact command with the request origin, adds no row, and answers queued', async () => {
        const { queue, commands, tokens, rows } = queueOf();
        queue.onPaneTokens(paneId('w1:p1'), wireOf({ 'compact-req-coordinator': 'r7' }));
        await settle();
        assert.deepEqual(commands.callsOf('compact').map((each) => each.args), [[{ tab: 'w1:t1', pane: 'w1:p1', note: null, origin: 'request' }]]);
        assert.deepEqual(rows, []);
        assert.ok(tokens.reports.some((report) => JSON.stringify(report.tokens).includes('queued')));
    });

    test('a refused compaction keeps the ask and answers the requester with a failure stage', async () => {
        const { queue, commands, tokens, asks } = queueOf();
        commands.answer('compact', () => Promise.resolve({ kind: 'refused', reason: 'not-a-lane', detail: null }));
        queue.onPaneTokens(paneId('w1:p1'), wireOf({ 'compact-req-coordinator': 'r7' }));
        await settle();
        assert.ok(tokens.reports.some((report) => JSON.stringify(report.tokens).includes('r7:failed-')));
        assert.equal(asks.seen(COMPACT_EXCHANGE, must(toolName('coordinator')), rid('r7')), 'seen');
        queue.onPaneTokens(paneId('w1:p1'), wireOf({ 'compact-req-coordinator': 'r7' }));
        await settle();
        assert.equal(commands.callsOf('compact').length, 1);
    });

    test('the stages of the compaction come back on the exchange id', async () => {
        const { queue, tokens } = queueOf();
        queue.onPaneTokens(paneId('w1:p1'), wireOf({ 'compact-req-coordinator': 'r7' }));
        await settle();
        const before = tokens.reports.length;
        queue.answer(askOf('r7'), paneId('w1:p1'), stageOf('running'));
        await settle();
        const written = tokens.reports.slice(before).map((report) => JSON.stringify(report.tokens));
        assert.equal(written.length, 1);
        assert.match(written[0] ?? '', /r7/u);
        assert.ok(toolName('coordinator'));
        assert.ok(rid('r7'));
        assert.ok(COMPACT_EXCHANGE);
    });
});

describe('the expanded view', () => {
    test('a stale story asks the curate command, once per change, and adds no row', async () => {
        const store = memoryStore();
        const ledger = new MemoryLedger().seed(fact('f1', 'now', 'Running the tests', NOW - 20 * 60_000));
        seed(store, { ...blankRecap(tabId('w1:t1')), at: instant(NOW - 180 * 60_000), sessions: [cursor('w1:p1')], tasks: [{ id: textOf('t1'), name: textOf(''), sessions: [paneIdOf('w1:p1')], sections: null, markdown: textOf('## Goal\n- x') }] });
        const rows: string[] = [];
        const commands = fakeDaemonCommands();
        const deps: ExpandedDeps = { records: store.records, ledger, stories: store.stories, session: store.session, boundaries: store.boundaries, requests: { requestCurate: (tab) => { rows.push(tab); } }, curate: () => commands, edits: () => [{ path: textOf('src/a.ts'), count: countOf(3) }] };
        const model = new ExpandedModel(deps);
        const shown = viewRecord({ tab: 'w1:t1', column: null, at: NOW, lanes: [{ pane: 'w1:p1', agent: 'claude', status: 'idle', title: 'orchestrator', cwd: null }] });
        model.read(tabId('w1:t1'), shown, instant(NOW));
        model.read(tabId('w1:t1'), shown, instant(NOW + 1000));
        await settle();
        assert.deepEqual(commands.callsOf('curate').map((each) => each.args), [['w1:t1', 'force-held-run']]);
        assert.deepEqual(rows, []);
    });
});

function wiredOver(world: Fleet): Wired {
    const flow = compactionFlow(world, 'focused', 'w1:p1', [[compacted]]);
    const lanes = new Map([[paneId('w1:p1'), laneFrom(seenLane({ paneId: 'w1:p1', tabId: 'w1:t1', workspaceId: 'w1', agent: 'claude', status: 'idle' }))]]);
    return { store: world.store, storeHost: 'terminal', router: { current: { ...emptyBoard(), seeded: boardSeeded(true), lanes } }, compaction: flow, claims: world.claims, fleet: { agents: () => world.agents } } as unknown as Wired;
}
const portOf = (world: Fleet): ReturnType<typeof daemonCommands> => {
    const wired = wiredOver(world);
    const daemon = { log: (): void => undefined, deps: { config: { loadSettings: () => ({ compactNote: 'skip' }) } } } as unknown as DaemonCore;
    return daemonCommands({ wired: () => wired, daemon, bus: { publish: () => undefined } as never, newId: newIdOf, now: () => instant(1), log: () => undefined });
};
const ask = { tab: tabId('w1:t1'), pane: paneId('w1:p1'), note: must(parseText('')), origin: 'operator' } as const;


async function typedAfter(calls: number): Promise<number> {
    const world = typingFleet({ 'w1:p1': 'idle' });
    const port = portOf(world);
    world.store.views.writeTab(viewRecord({ tab: 'w1:t1', column: null, at: 1, lanes: [{ pane: 'w1:p1', agent: 'claude', status: 'idle', title: 't', cwd: null }] }));
    for (let each = 0; each < calls; each += 1) { assert.equal((await port.compact(ask)).kind, 'ok'); }
    for (let round = 0; round < 40; round += 1) { await settle(); }
    return world.typed.length;
}


describe('a second compaction for a lane joins the first', () => {
    test('two compact commands for one lane type the compaction once', async () => {
        const once = await typedAfter(1);
        assert.ok(once > 0);
        assert.equal(await typedAfter(2), once);
    });
});

describe('a request compaction that an operator ask joins', () => {
    test('still ends with its own done as the last answer, and the operator ask writes no answer', async () => {
        const world = typingFleet({ 'w1:p1': 'idle' });
        world.store.views.writeTab(viewRecord({ tab: 'w1:t1', column: null, at: 1, lanes: [{ pane: 'w1:p1', agent: 'claude', status: 'idle', title: 't', cwd: null }] }));
        const wired = wiredOver(world);
        const daemon = { log: (): void => undefined, deps: { config: { loadSettings: () => ({ compactNote: 'skip', compaction: { target: { kind: 'focused' } } }) } } } as unknown as DaemonCore;
        const port = daemonCommands({ wired: () => wired, daemon, bus: { publish: () => undefined } as never, newId: newIdOf, now: () => instant(1), log: () => undefined });
        const queue = new CompactRequestQueue({ enabled: (): Presence => 'present', board: (): Board => wired.router.current, requests: { requestCompact: (): void => undefined }, asks: new MemoryAskLedger(), tokens: new RecordingTokens(), now: (): Instant => instant(1000), log: (): void => undefined });
        queue.useCommands(port);
        queue.onPaneTokens(paneId('w1:p1'), wireOf({ 'compact-req-coordinator': 'r7' }));
        assert.equal((await port.compact(ask)).kind, 'ok');
        for (let round = 0; round < 40; round += 1) { await settle(); }
        assert.ok(world.answered.length > 0);
        assert.ok(world.answered.every((line) => line.startsWith('r7 ')));
        assert.ok(world.answered.at(-1)?.startsWith('r7 w1:p1 done') ?? false);
    });
});

describe('the request poll', () => {
    test('a row written from outside is still taken by the running daemon', async () => {
        const harness = await daemonHarness({ env: { TAB_RECAP_HOSTS: 'terminal' } });
        try {
            const daemon = await harness.boot();
            await daemon.awaitLog(new RegExp(`daemon ${daemon.pid} up, state in `));
            const opened = openStoreAt(databaseFile(must(parseDirectory(harness.stateDir))));
            if (opened.kind !== 'ready') { throw new Error('the daemon store opens'); }
            opened.requests.request(tabId('w1:t1'));
            opened.requests.requestCurate(tabId('w1:t1'));
            await harness.advance(1_100);
            assert.deepEqual([requestRows(opened).refreshes(), requestRows(opened).curations()], [[], []]);
            opened.close();
        } finally {
            await harness.close();
        }
    });
});

function engineOf(commands: () => ReturnType<typeof fakeDaemonCommands> | null): { engine: DesktopEngine; rows: unknown[] } {
    const store = memoryStore();
    store.views.writeTab(viewRecord({ tab: 'w1:t1', column: null, at: 1, lanes: [{ pane: 'w1:p1', agent: 'claude', status: 'idle', title: 't', cwd: null }] }));
    const rows: unknown[] = [];
    const engine = new DesktopEngine({ ledger: store.ledger, stories: store.stories, records: store.records, views: store.views, printer: {} as never, now: (): Instant => instant(1000), republish: (): void => undefined, requests: { requestCompact: (row): void => { rows.push(row); } }, commands, agents: {} as never, typing: {} as never });
    return { engine, rows };
}

describe('the desktop engine and the api link', () => {
    test('the engine compacts through the compact command and adds no row', async () => {
        const commands = fakeDaemonCommands();
        const { engine, rows } = engineOf(() => commands);
        const started = engine.compact(tabId('w1:t1'), paneId('w1:p1'), must(parseText('keep the schema')));
        await settle();
        assert.equal(started.kind, 'queued');
        assert.deepEqual(commands.callsOf('compact').map((each) => each.args), [[{ tab: 'w1:t1', pane: 'w1:p1', note: 'keep the schema', origin: 'operator', keepsUnsupported: 'yes' }]]);
        assert.deepEqual(rows, []);
    });

    test('with no commands bound the engine still writes its row', () => {
        const { engine, rows } = engineOf(() => null);
        engine.compact(tabId('w1:t1'), paneId('w1:p1'), must(parseText('')));
        assert.equal(rows.length, 1);
    });

    test('the link hands out the commands it was given until they are released', () => {
        const link = apiLinkOf(new DaemonBus(() => instant(1000)), () => instant(1000));
        const commands = fakeDaemonCommands();
        assert.equal(link.commands(), null);
        const release = link.useCommands(commands);
        assert.equal(link.commands(), commands);
        release();
        assert.equal(link.commands(), null);
    });
});
