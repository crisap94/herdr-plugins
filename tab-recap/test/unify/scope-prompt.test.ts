import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { RecapJob, brand, cursorOf, grewOf, instant, sourcePathOf, textOf } from '@stateforge-labs/session-ledger';
import type { ChunkResult, LegacySessionReader as SessionReader, LegacyWriter as Writer, Located, PromptResult, RecapRequest, Text, Written } from '@stateforge-labs/session-ledger';
import type { Store } from '#src/adapters/db/database.ts';
import { mintFactId } from '#src/adapters/db/ledger-rows.ts';
import { DisplayedWriter } from '#src/adapters/job/scope-display.ts';
import { promptText } from '#src/adapters/job/prompts/recap-prompt.ts';
import { checkedLedger, checkedRecords } from '#src/ports/guarded-reads.ts';
import { laneFrom, seatOf } from '#src/recap/domain/lane.ts';
import { scratchDir } from '#test/db/support.ts';
import { matches } from '#test/e2e/support/replay-world.ts';
import { registryWith } from '#test/fakes/transcript-registry.ts';
import { agentKind, tabId } from '#test/support/ids.ts';
import { seenLane } from '#test/support/seen.ts';
import { NO_REPOS } from '#test/support.ts';
import { DESKTOP_LANE, DESKTOP_SOURCE, NOW, TERMINAL_LANE, TERMINAL_SOURCE, desktopTab, storeAt, type Lane } from './prompt-world.ts';
import { SCOPE_X, SCOPE_Y, SESSION_X, SESSION_Y, askOf, scopeWorld, scopesOn } from './scope-world.ts';

const SESSION = 'sess-1';
const SCOPE: Lane = { tab: `ss:claude:${SESSION}`, pane: SESSION, workspace: 'w1' };

function reader(source: string): SessionReader {
    return {
        agent: agentKind('claude'),
        inFlight: { kind: 'unsupported', why: 'unregistered-reader' },
        locate: (): Promise<Located> => Promise.resolve({ kind: 'located', source: sourcePathOf(source) }),
        latestPrompt: (): Promise<PromptResult> => Promise.resolve({ kind: 'prompt', text: null }),
        read: (): Promise<ChunkResult> => Promise.resolve({ kind: 'chunk', entries: [{ role: 'user', text: textOf('keep going') }], title: null, lastPrompt: null, harnessRecap: null, notes: [], position: { cursor: cursorOf(900), tail: null }, grew: grewOf(true) }),
    };
}

const laneOf = (lane: Lane): ReturnType<typeof laneFrom> => laneFrom(seenLane({ paneId: lane.pane, tabId: lane.tab, workspaceId: lane.workspace, agent: 'claude', session: SESSION }));

async function scopePrompt(store: Store, view: Lane, source: string): Promise<string> {
    store.scopes.enable();
    store.scopes.attach(tabId(view.tab), [laneOf(view)]);
    const requests: RecapRequest[] = [];
    const recording: Writer = { backend: textOf('fake'), contract: 'strict', write: (request): Promise<Written> => { requests.push(request); return Promise.resolve({ kind: 'written', text: textOf(JSON.stringify({ ops: [] })), costUsd: brand<number, 'Usd'>(0) }); } };
    const summarizer = new DisplayedWriter(recording, store.scopes);
    const job = new RecapJob({
        writerView: (): { readonly kind: 'full' } => ({ kind: 'full' }), mint: mintFactId, repos: NO_REPOS, transcripts: registryWith({ claude: reader(source) }),
        records: checkedRecords(store.records), ledger: checkedLedger(store.ledger), clock: { now: (): ReturnType<typeof instant> => instant(NOW) }, summarizer: (): Writer => summarizer,
        language: (): Text => brand<string, 'Text'>('en'), log: (): void => undefined,
    });
    job.request(tabId(SCOPE.tab), [seatOf(laneOf(SCOPE))], 'requested');
    await job.idle(tabId(SCOPE.tab));
    const [request] = requests;
    assert.ok(request !== undefined, 'the writer was asked');
    return promptText(request);
}

async function freshPrompt(view: Lane, source: string): Promise<string> {
    const dir = scratchDir('scope-prompt');
    const store = storeAt(join(dir, 'tab-recap.db'));
    try {
        desktopTab(store, SCOPE, source);
        return await scopePrompt(store, view, source);
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
}

test('with scopes on, a fresh single-lane TUI tab sends today\'s prompt', async () => {
    matches('unify-terminal-prompt.txt', await freshPrompt(TERMINAL_LANE, TERMINAL_SOURCE));
});

test('with scopes on, a fresh single-lane herdr-app tab sends today\'s prompt', async () => {
    matches('unify-desktop-prompt.txt', await freshPrompt(DESKTOP_LANE, DESKTOP_SOURCE));
});

test('the prompt names the view where the scope was first followed', async () => {
    const world = scopeWorld(scopesOn({ name: 'scope-prompt-pin' }));
    try {
        const terminal = world.lane(TERMINAL_LANE);
        const desktop = world.lane(DESKTOP_LANE);
        world.recaps.sync(tabId(TERMINAL_LANE.tab), [terminal]);
        world.recaps.sync(tabId(DESKTOP_LANE.tab), [desktop]);
        for (const n of [1, 2]) {
            world.say(SESSION_X, askOf(`pin ${n}`, 1));
            await world.turn(n === 1 ? DESKTOP_LANE : TERMINAL_LANE, [n === 1 ? desktop : terminal]);
        }
        world.recaps.sync(tabId(TERMINAL_LANE.tab), []);
        world.say(SESSION_X, askOf('pin 3', 1));
        await world.turn(DESKTOP_LANE, [desktop]);
        assert.equal(world.calls.length, 3);
        for (const call of world.calls) {
            assert.match(call.prompt, /<tab id="w1:t1" /);
            assert.match(call.prompt, /<agent id="a1" kind="claude" label="" pane="w1:p1"\/>/);
            assert.ok(!call.prompt.includes(DESKTOP_LANE.tab) && !call.prompt.includes('pane="t19"'));
        }
    } finally {
        world.done();
    }
});

test('no prompt carries a composed task id or another scope\'s fact', async () => {
    const world = scopeWorld(scopesOn({ name: 'scope-prompt-two' }));
    try {
        const first = world.lane(TERMINAL_LANE);
        const second = world.lane({ ...TERMINAL_LANE, pane: 'w1:p2' }, SESSION_Y);
        const bare = world.lane({ ...TERMINAL_LANE, pane: 'w1:p3' }, null, 'idle', 'codex');
        for (const n of [1, 2]) {
            world.say(SESSION_X, askOf(`xray ${n}`, 1));
            world.say(SESSION_Y, askOf(`yoke ${n}`, 1));
            world.codexSays(`zulu item 00${n}`);
            await world.turn(TERMINAL_LANE, [first, second, bare]);
        }
        assert.deepEqual(world.asked.toSorted(), [SCOPE_X, SCOPE_X, SCOPE_Y, SCOPE_Y, TERMINAL_LANE.tab, TERMINAL_LANE.tab].toSorted());
        const words = ['xray', 'yoke', 'zulu'];
        for (const call of world.calls) {
            const own = words.filter((word) => new RegExp(`[>"]${word} `).test(call.prompt));
            assert.equal(own.length, 1, `one scope's words in a prompt: ${own.join(', ')}`);
            assert.ok(!/id="\d+\./.test(call.prompt), 'no composed id');
            assert.ok(call.request.input.tasks.every((task) => !/^\d+\./.test(task.id)));
            assert.ok(call.request.input.ledgers.every((ledger) => ledger.task === null || !/^\d+\./.test(ledger.task)));
        }
        assert.ok(world.calls.filter((call) => call.prompt.includes('<fact ')).length >= 2, 'the second turn shows each scope its own ledger');
    } finally {
        world.done();
    }
});
