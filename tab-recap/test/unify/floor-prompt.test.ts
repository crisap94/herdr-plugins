import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import { RecapJob, brand, cursorOf, grewOf, instant, sourcePathOf, textOf } from '@stateforge-labs/session-ledger';
import type { ChunkResult, LegacySessionReader as SessionReader, LegacyWriter as Writer, Located, PromptResult, RecapRequest, Text, Written } from '@stateforge-labs/session-ledger';
import { storeOver, type Store } from '#src/adapters/db/database.ts';
import { openDatabase } from '#src/adapters/db/open.ts';
import { MIGRATIONS } from '#src/adapters/db/schema/index.ts';
import { mintFactId } from '#src/adapters/db/ledger-rows.ts';
import { promptText } from '#src/adapters/job/prompts/recap-prompt.ts';
import { FlooredRegistry } from '#src/adapters/transcripts/floored.ts';
import { checkedLedger, checkedRecords } from '#src/ports/guarded-reads.ts';
import type { SessionShare } from '#src/ports/session-history.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { registryWith } from '#test/fakes/transcript-registry.ts';
import { scratchDir } from '#test/db/support.ts';
import { matches } from '#test/e2e/support/replay-world.ts';
import { agentKind, tabId } from '#test/support/ids.ts';
import { NO_REPOS } from '#test/support.ts';
import { DESKTOP_LANE, DESKTOP_SOURCE, NOW, TERMINAL_LANE, desktopFixture, terminalFixture, type Lane } from './prompt-world.ts';
import { step } from './shared-world.ts';
import { floorWorld, runReads, seatOfLane, turnsOf, type FloorWorld } from './floor-world.ts';

const SHARE_ON = (): { readonly sessionShare: SessionShare } => ({ sessionShare: 'on' });

function fixedReader(seen: number[]): SessionReader {
    return {
        agent: agentKind('claude'),
        inFlight: { kind: 'unsupported', why: 'unregistered-reader' },
        locate: (): Promise<Located> => Promise.resolve({ kind: 'located', source: sourcePathOf(DESKTOP_SOURCE) }),
        latestPrompt: (): Promise<PromptResult> => Promise.resolve({ kind: 'prompt', text: null }),
        read: (_source: string, from: { readonly cursor: number }): Promise<ChunkResult> => {
            seen.push(from.cursor);
            return Promise.resolve({ kind: 'chunk', entries: [{ role: 'user', text: textOf('keep going') }], title: null, lastPrompt: null, harnessRecap: null, notes: [], position: { cursor: cursorOf(900), tail: null }, grew: grewOf(true) });
        },
    };
}

async function flooredPromptOf(store: Store, lane: Lane): Promise<string> {
    const requests: RecapRequest[] = [];
    const summarizer: Writer = {
        backend: textOf('fake'),
        contract: 'strict',
        write: (request: RecapRequest): Promise<Written> => { requests.push(request); return Promise.resolve({ kind: 'written', text: textOf(JSON.stringify({ ops: [] })), costUsd: brand<number, 'Usd'>(0) }); },
    };
    const clock = { now: (): ReturnType<typeof instant> => instant(NOW) };
    const job = new RecapJob({
        writerView: (): { readonly kind: 'full' } => ({ kind: 'full' }), mint: mintFactId, repos: NO_REPOS, transcripts: new FlooredRegistry(registryWith({ claude: fixedReader([]) }), store.floors, SHARE_ON, clock),
        records: checkedRecords(store.records), ledger: checkedLedger(store.ledger), clock, summarizer: (): Writer => summarizer,
        language: (): Text => brand<string, 'Text'>('en'), log: (): void => undefined,
    });
    job.request(tabId(lane.tab), [seatOfLane(lane, 'claude', 'sess-1')], 'requested');
    await job.idle(tabId(lane.tab));
    const [request] = requests;
    if (request === undefined) throw new Error('the writer was never asked');
    return promptText(request);
}

async function fixturePrompt(fill: (store: Store) => void, lane: Lane): Promise<string> {
    const dir = scratchDir('floor-prompt');
    const opened = openDatabase(fsPathOf(join(dir, 'tab-recap.db')), MIGRATIONS);
    if (opened.kind !== 'ready') throw new Error(`the store is ${opened.kind}`);
    const store = storeOver(opened.db, { share: (): SessionShare => 'on' });
    try {
        fill(store);
        return await flooredPromptOf(store, lane);
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
}

const SECOND_PANE: Lane = { tab: TERMINAL_LANE.tab, pane: 'w1:p2', workspace: TERMINAL_LANE.workspace };

async function twoPanes(seam: boolean): Promise<{ readonly prompt: string; readonly from: number | undefined; readonly first: number | undefined }> {
    const world = floorWorld({ name: `floor-prompt-panes-${String(seam)}`, seam });
    try {
        world.append(turnsOf('pane', 4));
        const stored = world.size();
        world.append(turnsOf('more', 2));
        step(world.store, { tab: TERMINAL_LANE.tab, at: world.clock.at - 3_600_000, lanes: [{ pane: TERMINAL_LANE.pane, source: world.source, cursor: stored }] });
        await world.turn(SECOND_PANE);
        return { prompt: world.calls.at(-1)?.prompt ?? '', from: runReads(world.store, TERMINAL_LANE.tab).find((read) => read.pane === SECOND_PANE.pane)?.from, first: world.reads[0]?.cursor };
    } finally {
        world.done();
    }
}

test('one tab, two panes on one source, no other tab', async () => {
    const floored = await twoPanes(true);
    const today = await twoPanes(false);
    assert.equal(floored.first, 0, 'the new pane reads from UNREAD, as today');
    assert.equal(floored.prompt, today.prompt, 'its prompt equals today\'s');
    assert.ok(floored.prompt.includes('pane ask 001'), 'the new pane reads the whole session');
    assert.equal(floored.from, today.from, 'run_read.from_cursor is today\'s rule');
});

test('a tab that shares nothing sends today\'s prompt', async () => {
    matches('unify-terminal-prompt.txt', await fixturePrompt(terminalFixture, TERMINAL_LANE));
    matches('unify-desktop-prompt.txt', await fixturePrompt(desktopFixture, DESKTOP_LANE));
});

const OTHER: Lane = { tab: 'w8:t1', pane: 'w8:p1', workspace: 'w8' };

async function liftedPrompt(own: 'behind' | 'at'): Promise<string> {
    const world = floorWorld({ name: `floor-prompt-lift-${own}` });
    try {
        world.append(turnsOf('early', 3));
        const behind = world.size();
        world.append(turnsOf('gap', 3));
        const floor = world.size();
        world.append(turnsOf('late', 2));
        const at = world.clock.at - 3_600_000;
        if (own === 'behind') {
            step(world.store, { tab: TERMINAL_LANE.tab, at, lanes: [{ pane: TERMINAL_LANE.pane, source: world.source, cursor: behind }] });
            step(world.store, { tab: OTHER.tab, at: at + 1, lanes: [{ pane: OTHER.pane, source: world.source, cursor: floor }] });
        } else {
            step(world.store, { tab: TERMINAL_LANE.tab, at, lanes: [{ pane: TERMINAL_LANE.pane, source: world.source, cursor: floor }] });
        }
        await world.turn(TERMINAL_LANE);
        return world.calls.at(-1)?.prompt ?? '';
    } finally {
        world.done();
    }
}

test('a lifted read gives the prompt a tab already at the floor would send', async () => {
    const lifted = await liftedPrompt('behind');
    assert.ok(lifted.includes('late ask 001') && !lifted.includes('gap ask'));
    assert.equal(lifted, await liftedPrompt('at'));
});

async function switchedPrompt(world: FloorWorld): Promise<string> {
    const old = world.sourceOf('5e55a0d0-1111-2222-3333-444455556666');
    world.appendTo('5e55a0d0-1111-2222-3333-444455556666', turnsOf('old', 2));
    step(world.store, { tab: TERMINAL_LANE.tab, at: world.clock.at - 7_200_000, lanes: [{ pane: TERMINAL_LANE.pane, source: old, cursor: 1_000 }], tasks: [{ key: 'old', name: 'Old session work', ops: [] }] });
    world.append(turnsOf('switched', 2));
    const attached = world.size();
    step(world.store, { tab: TERMINAL_LANE.tab, at: world.clock.at - 3_600_000, lanes: [{ pane: TERMINAL_LANE.pane, source: world.source, cursor: attached }], tasks: [{ key: 'new', name: 'New session work', ops: [] }] });
    world.append(turnsOf('after', 2));
    await world.turn(TERMINAL_LANE);
    return (world.calls.at(-1)?.prompt ?? '').replaceAll(world.dir, '<dir>');
}

test('a session-switched tab that shares nothing sends today\'s prompt', async () => {
    const world = floorWorld({ name: 'floor-prompt-switched' });
    try {
        const prompt = await switchedPrompt(world);
        assert.ok(prompt.includes('after ask 001'));
        matches('unify-switched-prompt.txt', prompt);
    } finally {
        world.done();
    }
});
