import { checkedLedger, checkedRecords } from '#src/ports/guarded-reads.ts';
import { kindOf } from '#test/fakes/agent-kind.ts';
import { policyOf, tuningOf } from './fakes/settings-readers.ts';
import { candidateFor } from './autocompact-world.ts';
import { test, after } from 'node:test';
import { registryWith } from '#test/fakes/transcript-registry.ts';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ClaudeTranscripts } from '#src/adapters/transcripts/claude/transcripts.ts';
import { splitReason } from '@stateforge-labs/session-ledger';
import { CodexTranscripts } from '#src/adapters/transcripts/codex/transcripts.ts';
import { OpencodeTranscripts } from '#src/adapters/transcripts/opencode/transcripts.ts';
import { compactionPlanner } from '#src/adapters/capability/compaction-plans.ts';
import { daemonTranscriptRegistry, IN_FLIGHT_CAPABILITIES, modalTranscriptRegistry } from '#src/adapters/transcripts/registry.ts';
import { ScreenTranscripts } from '#src/adapters/transcripts/screen.ts';
import { wireAutocompact } from '#src/daemon/autocompact.ts';
import { enumeratorFor } from '#src/daemon/backends.ts';
import { must } from '@stateforge-labs/session-ledger';
import { parseDirectory } from '@stateforge-labs/session-ledger';
import { MAKERS } from '#src/daemon/harness-makers.ts';
import type { Settings } from '#src/daemon/config.ts';
import { SafePointWatch } from '@stateforge-labs/session-ledger';
import type { LaneContexts } from '#src/recap/application/lane-contexts.ts';
import type { LaneRecent } from '#src/recap/application/lane-recent.ts';
import type { Informer } from '#src/recap/application/informer.ts';
import { LaneClaims } from '#src/recap/application/lane-claims.ts';
import { compactable, targetsOf } from '#src/recap/application/compaction-targets.ts';
import { RecapJob } from '@stateforge-labs/session-ledger';
import type { TabRecaps } from '#src/engine/tab-recaps.ts';
import { emptyBoard } from '#src/recap/domain/board.ts';
import { BACKEND_IDS, MODEL_DEFAULTS } from '@stateforge-labs/session-ledger';
import type { BackendId } from '@stateforge-labs/session-ledger';
import { parseText } from '@stateforge-labs/session-ledger';

type Kind = BackendId | 'gemini';
import { COMPACTABLE } from '@stateforge-labs/session-ledger';
import { REGISTERED_KINDS } from '@stateforge-labs/session-ledger';
import type { RegisteredKind } from '@stateforge-labs/session-ledger';
import { handoffPlanner, SETTLE_SOURCE } from '#src/adapters/capability/handoff-plans.ts';
import type { LocatedBy } from '#src/recap/domain/handoff-plan.ts';
import { HANDOFF_OBSERVATIONS, HANDOFF_OBSERVE_MS } from '#src/recap/application/handoff-limits.ts';
import type { ContextObserved as Observed } from '@stateforge-labs/session-ledger';
import { tabId, agentKind, paneId } from '#test/support/ids.ts';
import { laneFrom, seatOf } from '#src/recap/domain/lane.ts';
import type { FollowedSession } from '#src/recap/domain/lane.ts';
import type { TranscriptRegistry } from '@stateforge-labs/session-ledger';
import type { InFlightWhy as InFlightReason } from '@stateforge-labs/session-ledger';
import { duration, instant } from '@stateforge-labs/session-ledger';
import type { DeciderPort } from '@stateforge-labs/session-ledger';
import type { Written } from '@stateforge-labs/session-ledger';
import type { LegacyWriter as Writer } from '@stateforge-labs/session-ledger';
import type { ScreenOutcome, ScreenReader } from '#src/ports/screens.ts';
import { UNREAD, sourcePathOf } from '@stateforge-labs/session-ledger';
import type { Chunk, ChunkResult, Located, Mark } from '@stateforge-labs/session-ledger';
import type { LegacySessionReader as SessionReader } from '@stateforge-labs/session-ledger';
import { NO_REPOS } from '#test/support.ts';
import { memoryStore, storeRead } from '#test/db/support.ts';
import { opencodeFixture } from '#test/opencode-fixture.ts';
import { compactionFlow, typingFleet } from '#test/fakes/compaction-fleet.ts';
import { echoing, leaseSpy, senderOf, worldOf } from '#test/fakes/handoff-delivery.ts';
import type { LeaseSpy, World } from '#test/fakes/handoff-delivery.ts';
import { harness as handoffHarness, NOW, recapOf, request, SOURCE_LISTED, T1, TAB, TARGET, TEXT, task } from '#test/fakes/handoff-flow-harness.ts';
import type { FlowWorld } from '#test/fakes/handoff-flow-harness.ts';
import { fact } from '#test/fakes/fact-at.ts';
import { choice, customHarness, fakeRuntime } from '#test/fakes/harness-runtime.ts';
import { textOf } from './fakes/decider-fixtures.ts';
import { mintFactId } from '#src/adapters/db/ledger-rows.ts';
import { brand } from '@stateforge-labs/session-ledger';
import type { Text } from '@stateforge-labs/session-ledger';
import { countOf } from '@stateforge-labs/session-ledger';
import { runningOf } from '@stateforge-labs/session-ledger';
import { fsPathOf } from './fakes/transcript-lines.ts';
import { seenLane } from '#test/support/seen.ts';

const runtime = fakeRuntime({ scripts: {} });

const BUDGET = 1 << 20;
const dir = mkdtempSync(join(tmpdir(), 'recap-conformance-'));
after(() => { rmSync(dir, { recursive: true, force: true }); });

const FIXTURES = join(import.meta.dirname, 'fixtures');
const fixtureLines = (name: string): string[] => readFileSync(join(FIXTURES, name), 'utf8').split('\n').filter((line) => line !== '');
const lane = (agent: string, extra: { cwd?: string; session?: string; pane?: string } = {}): FollowedSession =>
    laneFrom(seenLane({ paneId: extra.pane ?? 'w1:p1', tabId: 'w1:t1', workspaceId: 'w1', agent, status: 'idle', ...(extra.cwd === undefined ? {} : { cwd: extra.cwd }), ...(extra.session === undefined ? {} : { session: extra.session }) }));
const today = (): string => { const day = new Date(); return join(String(day.getFullYear()), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0')); };

interface Row {
    readonly kind: Kind;
    readonly reader: SessionReader;
    readonly empty: FollowedSession;
    readonly recorded: FollowedSession;
    readonly unplaced: FollowedSession;
    readonly observed: Observed | null | 'absent';
    readonly marks: readonly Mark[] | 'absent';
    readonly inFlight: boolean;
    readonly prompt: string | null;
    readonly compactable: boolean;
}

function rows(): Row[] {
    const out: Row[] = [];

    mkdirSync(join(dir, 'claude', 'proj'), { recursive: true });
    writeFileSync(join(dir, 'claude', 'proj', 'empty.jsonl'), '');
    copyFileSync(join(FIXTURES, 'claude-compact-boundary.jsonl'), join(dir, 'claude', 'proj', 'recorded.jsonl'));
    out.push({
        kind: 'claude', reader: new ClaudeTranscripts(fsPathOf(join(dir, 'claude'))),
        empty: lane('claude', { session: 'empty' }), recorded: lane('claude', { session: 'recorded' }), unplaced: lane('claude'),
        observed: { tokens: countOf(3057), peak: countOf(39532), window: null, model: null },
        marks: [{ kind: 'compacted', at: instant(Date.parse('2026-10-07T16:38:09.490Z')), tokensBefore: countOf(39532), tokensAfter: countOf(3057), tookMs: duration(15588), trigger: 'manual' }],
        inFlight: true,
        prompt: 'keep going',
        compactable: true,
    });

    const codexRoot = join(dir, 'codex');
    const day = join(codexRoot, today());
    mkdirSync(day, { recursive: true });
    writeFileSync(join(day, 'rollout-empty.jsonl'), `${JSON.stringify({ type: 'session_meta', payload: { cwd: '/empty' } })}\n`);
    const prompt = { type: 'response_item', timestamp: '2026-10-06T13:08:00.000Z', payload: { type: 'message', role: 'user', content: [{ text: textOf('keep going') }] } };
    writeFileSync(join(day, 'rollout-recorded.jsonl'), [JSON.stringify({ type: 'session_meta', payload: { cwd: '/repo' } }), JSON.stringify(prompt), ...fixtureLines('codex-compacted.jsonl')].join('\n') + '\n');
    out.push({
        kind: 'codex', reader: new CodexTranscripts(fsPathOf(codexRoot)),
        empty: lane('codex', { cwd: '/empty' }), recorded: lane('codex', { cwd: '/repo' }), unplaced: lane('codex'),
        observed: { tokens: countOf(4617), peak: countOf(4617), window: countOf(258_400), model: null },
        marks: [{ kind: 'compacted', at: instant(Date.parse('2026-10-06T13:09:05.181Z')), tokensBefore: countOf(17133), tokensAfter: countOf(4617) }],
        inFlight: true,
        prompt: 'keep going',
        compactable: true,
    });

    const database = opencodeFixture(dir);
    database.add({ id: 'm1', session: 'ses_new', role: 'user', updated: 100, parts: [{ type: 'text', text: textOf('keep going') }] });
    const created = 1_790_000_009_000;
    database.add({ id: 'm2', session: 'ses_new', role: 'assistant', updated: 120, data: { 'summary': true, mode: 'compaction', providerID: 'acme', modelID: 'big-1', time: { created, completed: created + 7000 }, tokens: { input: 900, output: 80, cache: { read: 100, write: 20 } } }, parts: [{ type: 'text', text: '## Goal\nRename.' }] });
    database.close();
    out.push({
        kind: 'opencode', reader: new OpencodeTranscripts(fsPathOf(database.db)),
        empty: lane('opencode', { cwd: '/elsewhere' }), recorded: lane('opencode', { cwd: '/repo' }), unplaced: lane('opencode'),
        observed: { tokens: countOf(1020), peak: countOf(1020), window: null, model: textOf('acme/big-1') },
        marks: [{ kind: 'compacted', at: instant(created), tokensBefore: countOf(1020), tookMs: duration(7000) }],
        inFlight: true,
        prompt: 'keep going',
        compactable: true,
    });

    const screens: ScreenReader = { readScreen: (pane): Promise<ScreenOutcome> => Promise.resolve({ kind: 'screen', text: textOf(pane === 'w1:p8' ? '' : 'I fixed the parser and the tests pass.'), revision: countOf(1), truncated: 'absent' }) };
    out.push({
        kind: 'gemini', reader: new ScreenTranscripts(screens, (agent) => (agent === 'gemini' ? 'present' : 'absent')),
        empty: lane('gemini', { pane: 'w1:p8' }), recorded: lane('gemini', { pane: 'w1:p3' }), unplaced: lane('zed'),
        observed: 'absent',
        marks: 'absent',
        inFlight: false,
        prompt: null,
        compactable: false,
    });
    return out;
}

const ROWS = rows();

function observedPinFor(kind: Kind): string {
    switch (kind) {
        case 'claude': return '; pins today: peak uses boundary preTokens, with no window or model stated';
        case 'codex': return '; pins today: peak is the post-compaction token_count and preTokens appears only in the mark';
        case 'opencode': return '; pins today: output tokens are excluded and provider/model come from the message';
        case 'gemini': return '; pins today: a screen has no observed method and LaneContexts cannot read it';
        case 'custom': return '';
    }
    return '';
}

const chunkOf = async (result: Promise<ChunkResult>): Promise<Chunk> => {
    const got = await result;
    assert.equal(got.kind, 'chunk', JSON.stringify(got));
    return got;
};
const sourceOf = (found: Located): string => {
    assert.equal(found.kind, 'located', JSON.stringify(found));
    return found.source;
};

async function skipOf(readers: TranscriptRegistry, placed: FollowedSession, kind: Kind): Promise<{ readonly gate: string; readonly detail: string | null } | undefined> {
    const store = memoryStore();
    store.db.prepare("INSERT INTO tab (id, first_seen, last_seen) VALUES ('w1:t1', 1, 1)").run();
    const decider: DeciderPort = { label: textOf('fake'), ask: () => Promise.reject(new Error('the decider is not reached when the in-flight gate stops the lane')) };
    const env = (key: string): string | undefined => (key === 'TAB_RECAP_AUTOCOMPACT_KINDS' ? kind : undefined);
    const config = { autocompact: { ...policyOf(env), mode: 'on' }, tuning: tuningOf(() => undefined) } as unknown as Settings;
    const service: SafePointWatch = wireAutocompact({
        config: () => config, awaiting: () => Promise.resolve({ kind: 'clear' }), store, transcripts: readers,
        contexts: { of: () => ({ tokens: 620_000, window: 1_000_000, source: 'observed' }) } as unknown as LaneContexts,
        recent: { of: () => Promise.resolve([]) } as unknown as LaneRecent,
        recaps: { refresh: (): Promise<void> => Promise.resolve(), flush: (): Promise<void> => Promise.resolve() } satisfies Pick<TabRecaps, 'refresh' | 'flush'>,
        informer: { current: emptyBoard() } as unknown as Informer,
        decider: () => decider, events: { lane: () => undefined, inWorkspace: () => undefined },
        claims: new LaneClaims(), log: () => undefined,
    });
    await service.consider(candidateFor(placed));
    const [skip] = store.decisions.skips();
    return skip === undefined ? undefined : { gate: skip.gate, detail: skip.detail ?? null };
}

for (const row of ROWS) {
    test(`${row.kind}: locate places a lane, or says why it cannot, and never throws`, async () => {
        for (const each of [row.empty, row.recorded]) {
            assert.equal((await row.reader.locate(seatOf(each))).kind, 'located');
        }
        assert.equal((await row.reader.locate(seatOf(row.unplaced))).kind, 'unknown');
    });

    test(`${row.kind}: a read from the start, then from its own position, finds nothing new the second time`, async () => {
        for (const each of [row.empty, row.recorded]) {
            const source = sourceOf(await row.reader.locate(seatOf(each)));
            const first = await chunkOf(row.reader.read(sourcePathOf(source), UNREAD, countOf(BUDGET)));
            const second = await chunkOf(row.reader.read(sourcePathOf(source), first.position, countOf(BUDGET)));
            assert.equal(second.grew, false);
        }
        const empty = await chunkOf(row.reader.read(sourcePathOf(sourceOf(await row.reader.locate(seatOf(row.empty)))), UNREAD, countOf(BUDGET)));
        assert.equal(empty.entries.length, 0, 'an empty source yields no entries');
    });

    test(`${row.kind}: latestPrompt finds the newest user prompt of the recorded source, and reading it moves no position${row.kind === 'gemini' ? '; pins today: a screen cannot say what the operator typed' : ''}`, async () => {
        const source = sourceOf(await row.reader.locate(seatOf(row.recorded)));
        const before = await chunkOf(row.reader.read(sourcePathOf(source), UNREAD, countOf(BUDGET)));
        assert.deepEqual(await row.reader.latestPrompt(sourcePathOf(source), countOf(BUDGET)), { kind: 'prompt', text: row.prompt });
        const later = await chunkOf(row.reader.read(sourcePathOf(source), UNREAD, countOf(BUDGET)));
        assert.deepEqual([later.position, later.entries.length], [before.position, before.entries.length]);
    });

    test(`${row.kind}: observed is null for an empty source; the recorded one gives today's numbers, or the method is absent${observedPinFor(row.kind)}`, async () => {
        if (row.observed === 'absent') {
            assert.equal(typeof row.reader.observed, 'undefined');
            return;
        }
        assert.equal(typeof row.reader.observed, 'function');
        const empty = await row.reader.observed?.(sourcePathOf(sourceOf(await row.reader.locate(seatOf(row.empty)))), countOf(BUDGET));
        assert.deepEqual(empty, { kind: 'observed', observed: null });
        const recorded = await row.reader.observed?.(sourcePathOf(sourceOf(await row.reader.locate(seatOf(row.recorded)))), countOf(BUDGET));
        assert.deepEqual(recorded, { kind: 'observed', observed: row.observed });
    });

    test(`${row.kind}: the compaction marks of the recorded source are the ones the existing tests expect; a screen reports none${row.kind === 'gemini' ? '; pins today: screen has no marks, so a compaction would be unconfirmed but is not reachable today' : ''}`, async () => {
        const chunk = await chunkOf(row.reader.read(sourcePathOf(sourceOf(await row.reader.locate(seatOf(row.recorded)))), UNREAD, countOf(BUDGET)));
        if (row.marks === 'absent') {
            assert.equal(chunk.marks, undefined);
            return;
        }
        assert.deepEqual(chunk.marks, row.marks);
    });

    test(`${row.kind}: inFlight capability is explicit and autocompact reports its reason`, async () => {
        if (!row.inFlight) {
            const capability = row.reader.inFlight;
            if (capability.kind !== 'unsupported') throw new Error('the screen reader must declare unsupported in-flight work');
            const skip = await skipOf(row.kind === 'gemini' ? registryWith({}, row.reader) : registryWith({ [row.reader.agent]: row.reader }), row.recorded, row.kind);
            assert.deepEqual(skip, { gate: 'in-flight', detail: 'screen transcripts do not contain in-flight work' });
            return;
        }
        const capability = row.reader.inFlight;
        if (capability.kind !== 'supported') throw new Error(`${row.kind} must support in-flight work`);
        const { split } = capability;
        if (split.kind === 'foreground-only') assert.ok(splitReason(split.why, must(parseText(row.kind))).includes(row.kind), `${row.kind} names its foreground-only split`);
        const found = await capability.read(sourcePathOf(sourceOf(await row.reader.locate(seatOf(row.recorded)))), countOf(BUDGET));
        assert.deepEqual(found, { kind: 'in-flight', count: runningOf(0), background: [] });
    });

    test(`${row.kind}: ${row.compactable ? 'offered a compaction' : 'not offered a compaction'}`, () => {
        const offered = targetsOf([row.recorded], { kind: 'all' }, { pane: null, focused: null });
        assert.equal(offered.length, row.compactable ? 1 : 0);
        assert.equal(compactable([row.recorded]).length, row.compactable ? 1 : 0);
    });
}

test('pins today: COMPACTABLE is claude, codex and opencode; gemini and custom are not offered', () => {
    assert.deepEqual(COMPACTABLE, ['claude', 'codex', 'opencode']);
    assert.deepEqual(compactable([lane('gemini'), lane('custom')]), []);
});

test('registered kind flags match transcript and compaction lookup outcomes', () => {
    const transcripts = modalTranscriptRegistry();
    const inFlight: Readonly<Record<string, { readonly kind: string }>> = IN_FLIGHT_CAPABILITIES;
    for (const [kind, flags] of Object.entries(REGISTERED_KINDS)) {
        assert.equal(transcripts.exact(agentKind(kind)) !== undefined, flags.hasTranscript, `${kind} transcript capability`);
        assert.equal(compactionPlanner.forKind(kindOf(kind), textOf('')).kind === 'supported', flags.compactable, `${kind} compaction capability`);
        assert.equal(inFlight[kind]?.kind === 'supported', flags.hasTranscript, `${kind} in-flight capability`);
    }
});

test('gemini history and compaction lookups refuse with their established wording', () => {
    assert.equal(modalTranscriptRegistry().exact(agentKind('gemini')), undefined);
    assert.deepEqual(compactionPlanner.forKind(kindOf('gemini'), textOf('')), { kind: 'unsupported', why: 'no compaction plan is registered for gemini' });
});

test('unavailable reasons name the kind for the modal and the daemon registries alike', () => {
    const screens: ScreenReader = { readScreen: (): Promise<ScreenOutcome> => Promise.resolve({ kind: 'screen', text: textOf(''), revision: countOf(1), truncated: 'absent' }) };
    const daemon = daemonTranscriptRegistry(screens, () => 'present');
    assert.equal(modalTranscriptRegistry().unavailableReason(agentKind('gemini')), 'no reader for gemini');
    assert.equal(modalTranscriptRegistry().unavailableReason(agentKind('zed')), 'no reader for zed');
    assert.equal(daemon.unavailableReason(agentKind('gemini')), 'no reader for gemini');
    assert.equal(daemon.unavailableReason(agentKind('zed')), 'no reader for zed');
});

test('a registered kind with no reader in the registry names the missing transcript reader', async () => {
    const codex = lane('codex', { pane: 'w1:p5', cwd: '/repo', session: 'c1' });
    assert.deepEqual(await skipOf(registryWith({}), codex, 'codex'), { gate: 'in-flight', detail: 'no transcript reader for codex' });
});

test('a registered transcript reader without in-flight support shows its declared reason', async () => {
    const base = ROWS.find((row) => row.kind === 'codex');
    assert.ok(base);
    const why: InFlightReason = 'unregistered-reader';
    const reader: SessionReader = {
        agent: agentKind('codex'), inFlight: { kind: 'unsupported', why }, locate: (placed) => base.reader.locate(placed),
        read: (source, was, budget) => base.reader.read(source, was, budget), latestPrompt: (source, budget) => base.reader.latestPrompt(source, budget),
    };
    assert.deepEqual(await skipOf(registryWith({ codex: reader }), base.recorded, 'codex'), { gate: 'in-flight', detail: 'no transcript reader for codex' });
});

test('every BACKEND_IDS id has a maker that names itself; custom has no model or enumerator; pins today: custom label ignores model setting', () => {
    const config = { backend: 'auto', models: { claude: 'haiku', codex: '', opencode: '', antigravity: '', custom: '', endpoint: '' }, effort: 'default', customCommand: 'my-llm --model x', timeoutMs: 1000 } as unknown as Settings;
    assert.deepEqual(Object.keys(MAKERS).toSorted(), [...BACKEND_IDS].toSorted());
    for (const id of BACKEND_IDS) {
        assert.equal(MAKERS[id](config, must(parseDirectory(dir)), runtime).id, id);
    }
    assert.equal(MODEL_DEFAULTS.custom, '');
    assert.equal(enumeratorFor({ ...config, backend: 'custom' }, ['custom'], must(parseDirectory(dir)), runtime), null);
    for (const id of BACKEND_IDS.filter((each) => each !== 'custom')) {
        assert.notEqual(enumeratorFor({ ...config, backend: id }, [id], must(parseDirectory(dir)), runtime), null, `${id} enumerates`);
    }
    const harness = customHarness('my-llm --model x', dir, 1000);
    assert.equal(harness.label(choice('gpt-x', 'high')), 'custom/my-llm');
});

test('gemini refuses: not compactable, `no reader for gemini` in the recap, and autocompact stops the lane in-flight (with the kind enabled)', async () => {
    const gemini = lane('gemini', { pane: 'w1:p5', cwd: '/repo', session: 'h1' });
    assert.deepEqual(targetsOf([gemini], { kind: 'all' }, { pane: null, focused: null }), []);
    const world = typingFleet({ 'w1:p5': 'idle' });
    await compactionFlow(world, 'all', null, [[]], [gemini]).run({ tab: tabId('w1:t1'), pane: null, note: null });
    assert.deepEqual(world.typed, [], 'nothing is typed into gemini');
    assert.match(world.toasts.join('\n'), /No agent here can be compacted/);

    const store = memoryStore();
    const writer: Writer = { backend: textOf('fake'), contract: 'strict', write: (): Promise<Written> => Promise.resolve({ kind: 'written', text: textOf('{"ops":[]}'), costUsd: brand<number, 'Usd'>(0) }) };
    const job = new RecapJob({ writerView: (): { readonly kind: 'full' } => ({ kind: 'full' }), mint: mintFactId,
        repos: NO_REPOS, transcripts: registryWith({}), records: checkedRecords(store.records), ledger: checkedLedger(store.ledger),
        clock: { now: (): ReturnType<typeof instant> => instant(3) }, summarizer: (): Writer => writer,
        language: (): Text => brand<string, 'Text'>('en'), log: (): void => undefined,
    });
    await job.refreshNow(tabId('w1:t1'), [seatOf(gemini)]);
    assert.match(storeRead(store.records.readRecap(tabId('w1:t1')))?.error ?? '', /w1:p5: no reader for gemini/);

    assert.deepEqual(await skipOf(registryWith({}), gemini, 'gemini'), { gate: 'in-flight', detail: 'no transcript reader for gemini' });
});

type HandoffPin =
    | { readonly kind: 'supported'; readonly settleMs: number; readonly trials: number; readonly locatedBy: LocatedBy }
    | { readonly kind: 'unsupported'; readonly reason: 'no-plan' };

const HANDOFF_PINS = {
    claude: { kind: 'supported', settleMs: 10_000, trials: 130, locatedBy: 'session' },
    codex: { kind: 'supported', settleMs: 3_000, trials: 130, locatedBy: 'directory' },
    opencode: { kind: 'supported', settleMs: 60_000, trials: 77, locatedBy: 'directory' },
    antigravity: { kind: 'unsupported', reason: 'no-plan' },
} satisfies Record<RegisteredKind, HandoffPin>;

function handoffRows(kind: RegisteredKind, pin: HandoffPin): void {
    if (pin.kind === 'unsupported') {
        test(`${kind} handoff: explicitly unsupported (${pin.reason})`, () => {
            assert.deepEqual(handoffPlanner.forKind(kindOf(kind)), { kind: 'unsupported', reason: pin.reason });
        });
        return;
    }
    const deliveryOf = (over: Partial<World> = {}): World => worldOf({ agent: kind, locatedBy: pin.locatedBy, ...over });
    const flowOf = (world: World, typing: LeaseSpy, over: Partial<FlowWorld> = {}): ReturnType<typeof handoffHarness> => handoffHarness({ targetAgent: kind, ...over }, senderOf(world, typing.port));
    const working = { kind: 'agent', agent: agentKind(kind), status: 'working' } as const;

    test(`${kind} handoff: the plan is one prompt with either evidence, no retry, its settle time and its locating key`, () => {
        assert.deepEqual(handoffPlanner.forKind(kindOf(kind)), {
            kind: 'supported',
            plan: { delivery: 'prompt', evidence: 'either', retry: 'none', settle: { after: duration(pin.settleMs), evidence: { trials: pin.trials, source: SETTLE_SOURCE } }, locatedBy: pin.locatedBy },
        });
    });

    test(`${kind} handoff: a delivered text is one prompt with no wait or stall, under a lease taken at once and released, held for the settle time, and confirmed by its transcript at the first look`, async () => {
        const world = echoing(deliveryOf({ latest: 'older' }));
        const typing = leaseSpy('taken');
        const h = flowOf(world, typing);
        assert.deepEqual(await h.flow.run(request()), { kind: 'delivered' });
        assert.deepEqual(typing.acquired, [['w1:p2', 0]]);
        assert.deepEqual(typing.released, ['w1:p2']);
        assert.deepEqual(world.sent, [{ pane: 'w1:p2', text: TEXT, wait: undefined, behavior: { stall: 'refuses-stall' } }]);
        assert.deepEqual(h.pauses, [pin.settleMs]);
        assert.deepEqual(world.pauses, [HANDOFF_OBSERVE_MS]);
    });

    test(`${kind} handoff: a send that throws is failed transport, is sent once, and releases the lease`, async () => {
        const world = deliveryOf({ faults: { prompt: true } });
        const typing = leaseSpy('taken');
        assert.deepEqual(await flowOf(world, typing).flow.run(request()), { kind: 'failed', reason: 'transport' });
        assert.equal(world.sent.length, 1);
        assert.deepEqual(world.pauses, []);
        assert.deepEqual(typing.released, ['w1:p2']);
    });

    test(`${kind} handoff: a target that reports blocked when the text is sent is refused status-not-ready and never confirmed`, async () => {
        const world = deliveryOf({ sendReply: { kind: 'blocked' } });
        assert.deepEqual(await flowOf(world, leaseSpy('taken')).flow.run(request()), { kind: 'refused', reason: 'status-not-ready' });
        assert.equal(world.sent.length, 1);
        assert.deepEqual(world.pauses, []);
    });

    test(`${kind} handoff: an earlier handoff with the same text is not mistaken for this one, and confirmation gives up after HANDOFF_OBSERVATIONS looks, one second apart, without a second send`, async () => {
        const world = deliveryOf({ latest: TEXT });
        assert.deepEqual(await flowOf(world, leaseSpy('taken')).flow.run(request()), { kind: 'failed', reason: 'unconfirmed' });
        assert.deepEqual(world.pauses, Array.from({ length: HANDOFF_OBSERVATIONS }, () => HANDOFF_OBSERVE_MS));
        assert.equal(world.sent.length, 1);
    });

    test(`${kind} handoff: a newer prompt that is not this handoff does not confirm it`, async () => {
        const world = deliveryOf({ latest: 'older' });
        world.onPause = (count: number): void => {
            if (count === 1) {
                world.latest = 'an unrelated prompt typed after the handoff';
            }
        };
        assert.deepEqual(await flowOf(world, leaseSpy('taken')).flow.run(request()), { kind: 'failed', reason: 'unconfirmed' });
        assert.equal(world.pauses.length, HANDOFF_OBSERVATIONS);
    });

    test(`${kind} handoff: a throw while reading confirmation evidence is failed unconfirmed, not transport, and the text is not sent again`, async () => {
        const world = deliveryOf({ latest: 'older', faults: { status: true } });
        assert.deepEqual(await flowOf(world, leaseSpy('taken')).flow.run(request()), { kind: 'failed', reason: 'unconfirmed' });
        assert.equal(world.sent.length, 1);
    });

    test(`${kind} handoff: a fresh lane whose transcript appears during the looks is found by re-locating and delivered`, async () => {
        const world = deliveryOf({ located: false, latest: null });
        world.onPause = (count: number): void => {
            if (count === 2) {
                world.located = true;
                world.latest = TEXT;
            }
        };
        assert.deepEqual(await flowOf(world, leaseSpy('taken')).flow.run(request()), { kind: 'delivered' });
        assert.equal(world.pauses.length, 2);
    });

    test(`${kind} handoff: a second lane of this kind in the same directory makes the directory transcript shared, so only status confirms when the kind is located by directory`, async () => {
        const shared = pin.locatedBy === 'directory';
        const idle = echoing(deliveryOf({ latest: 'older' }));
        assert.deepEqual(await flowOf(idle, leaseSpy('taken'), { peer: true }).flow.run(request()), shared ? { kind: 'failed', reason: 'unconfirmed' } : { kind: 'delivered' });
        const busy = echoing(deliveryOf({ latest: 'older', agentState: working }));
        assert.deepEqual(await flowOf(busy, leaseSpy('taken'), { peer: true }).flow.run(request()), { kind: 'delivered' });
    });

    test(`${kind} handoff: a target whose locating key is not known is confirmed by status only`, async () => {
        const idle = echoing(deliveryOf({ latest: 'older', session: null }));
        assert.deepEqual(await flowOf(idle, leaseSpy('taken'), { targetKeyKnown: false }).flow.run(request()), { kind: 'failed', reason: 'unconfirmed' });
        const busy = echoing(deliveryOf({ latest: 'older', session: null, agentState: working }));
        assert.deepEqual(await flowOf(busy, leaseSpy('taken'), { targetKeyKnown: false }).flow.run(request()), { kind: 'delivered' });
    });

    test(`${kind} handoff: a target that is not ready starts no refresh, reads nothing and takes no claim`, async () => {
        const h = handoffHarness({ targetAgent: kind, targetStatus: 'working' });
        assert.deepEqual(await h.flow.run(request({ refresh: 'refresh-first' })), { kind: 'refused', reason: 'status-not-ready' });
        assert.deepEqual(h.calls, []);
        assert.equal(h.claims.has(TARGET), 'free');
    });

    test(`${kind} handoff: a compaction already holding the target starts no refresh`, async () => {
        const h = handoffHarness({ targetAgent: kind });
        h.claims.claim(paneId(String(TARGET)), 'compaction');
        assert.deepEqual(await h.flow.run(request({ refresh: 'refresh-first' })), { kind: 'refused', reason: 'lane-busy' });
        assert.equal(h.calls.some((call) => call.startsWith('refresh')), false);
    });

    test(`${kind} handoff: a refresh that gives a lane its first ledger renders the facts it produced`, async () => {
        const f = fact('f1', 'goal', 'Ship the parser', NOW - 1000, { task: T1 });
        const h = handoffHarness({ targetAgent: kind, recap: recapOf(), facts: [f], onRefresh: (): void => { h.world.recap = SOURCE_LISTED(); } });
        assert.deepEqual(await h.flow.run(request({ refresh: 'refresh-first' })), { kind: 'delivered' });
        assert.deepEqual(h.renders.map((input) => input.facts), [[f]]);
    });

    test(`${kind} handoff: a refresh that moves the source lane to another task renders that task`, async () => {
        const f = fact('f2', 'goal', 'Ship the writer', NOW - 1000, { task: { scope: TAB, key: textOf('t2') } });
        const h = handoffHarness({ targetAgent: kind, facts: [f], onRefresh: (): void => { h.world.recap = recapOf(task('t2', ['w1:p1'])); } });
        assert.deepEqual(await h.flow.run(request({ refresh: 'refresh-first' })), { kind: 'delivered' });
        assert.deepEqual(h.renders.map((input) => input.facts), [[f]]);
    });

    test(`${kind} handoff: a target that turns working during the refresh is refused status-not-ready and nothing is typed`, async () => {
        const world = deliveryOf({ latest: 'older' });
        const typing = leaseSpy('taken');
        const h = handoffHarness({ targetAgent: kind, onRefresh: (): void => { h.world.targetStatus = 'working'; } }, senderOf(world, typing.port));
        assert.deepEqual(await h.flow.run(request({ refresh: 'refresh-first' })), { kind: 'refused', reason: 'status-not-ready' });
        assert.deepEqual(world.sent, []);
        assert.deepEqual(typing.acquired, []);
    });
}

test('handoff confirmation is pinned to 20 looks, one second apart, for every kind', () => {
    assert.deepEqual([HANDOFF_OBSERVATIONS, HANDOFF_OBSERVE_MS], [20, 1000]);
});

for (const kind of Object.keys(HANDOFF_PINS) as RegisteredKind[]) {
    handoffRows(kind, HANDOFF_PINS[kind]);
}
