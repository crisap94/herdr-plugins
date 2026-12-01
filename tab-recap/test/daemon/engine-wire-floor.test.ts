import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { cursorOf, grewOf, instant, must, parseHarnessKind, parseSessionKey, sourcePathOf, textOf, type Clock, type Instant } from '@stateforge-labs/session-ledger';
import type { ChunkResult, Curating, LegacySessionReader as SessionReader, LegacyWriter as Writer, Located, PromptResult, Written } from '@stateforge-labs/session-ledger';
import { brand } from '@stateforge-labs/session-ledger';
import { wireEngine } from '#src/daemon/engine-wire.ts';
import { FlooredRegistry } from '#src/adapters/transcripts/floored.ts';
import { scopeOf } from '#src/engine/engine-adapter.ts';
import { EventStream } from '#src/recap/application/lane-events.ts';
import { emptyBoard } from '#src/recap/domain/board.ts';
import { memoryStore } from '#test/db/support.ts';
import { registryWith } from '#test/fakes/transcript-registry.ts';
import { agentKind, tabId } from '#test/support/ids.ts';
import { NO_REPOS } from '#test/support.ts';
import { DESKTOP_LANE, TERMINAL_LANE } from '#test/unify/floor-world.ts';

const streamParts: ConstructorParameters<typeof EventStream>[0] = {
    tokens: { report: () => Promise.resolve({ kind: 'done' }) },
    workspaces: { reportWorkspace: () => Promise.resolve({ kind: 'done' }), workspaces: () => Promise.resolve({ kind: 'workspaces', ids: [] }) },
    enabled: () => 'absent',
    startedAt: instant(1),
    log: (): void => undefined,
};

async function settled(until: () => boolean): Promise<void> {
    for (let turn = 0; turn < 400 && !until(); turn += 1) {
        await new Promise((resolve) => { setImmediate(resolve); });
    }
}

test('one floored registry for both hosts', async () => {
    const reads: string[] = [];
    const logs: string[] = [];
    const reader: SessionReader = {
        agent: agentKind('claude'),
        inFlight: { kind: 'unsupported', why: 'unregistered-reader' },
        locate: (session): Promise<Located> => Promise.resolve({ kind: 'located', source: sourcePathOf(`/t/${session.key}.jsonl`) }),
        latestPrompt: (): Promise<PromptResult> => Promise.resolve({ kind: 'prompt', text: null }),
        read: (source): Promise<ChunkResult> => {
            reads.push(source);
            return Promise.resolve({ kind: 'chunk', entries: [{ role: 'user', text: textOf('go') }], title: null, lastPrompt: null, harnessRecap: null, notes: [], position: { cursor: cursorOf(7), tail: null }, grew: grewOf(true) });
        },
    };
    const recording = registryWith({ claude: reader });
    const asked = mock.method(recording, 'exact');
    const floored = mock.method(FlooredRegistry.prototype, 'exact');
    const store = memoryStore();
    try {
        const summarizer: Writer = { backend: textOf('fake'), contract: 'strict', write: (): Promise<Written> => Promise.resolve({ kind: 'written', text: textOf(JSON.stringify({ ops: [] })), costUsd: brand<number, 'Usd'>(0) }) };
        const clock: Clock = { now: (): Instant => instant(1_000) };
        const curation: Curating = { request: (): Promise<void> => Promise.resolve(), afterRun: (): Promise<void> => Promise.resolve() };
        const events = new EventStream(streamParts);
        const { engine } = wireEngine({ store, backends: { summarizer: (): Writer => summarizer, enumerator: (): null => null }, transcripts: recording, clock, repos: NO_REPOS, curation, events, board: emptyBoard, ledger: (): void => undefined, log: (line): void => { logs.push(line); } });
        for (const lane of [TERMINAL_LANE, DESKTOP_LANE]) {
            const scope = scopeOf(tabId(lane.tab));
            if (scope === null) throw new Error(`${lane.tab} is a scope`);
            engine.follow(scope, { key: must(parseSessionKey(lane.pane)), harness: must(parseHarnessKind('claude')), session: null, cwd: null, title: null });
            await engine.refresh(scope);
        }
        await settled(() => reads.length >= 2);
        assert.equal(reads.length, 2, `a terminal and a desktop tab both read through the engine: ${logs.join(' | ')}`);
        const owners = new Set(floored.mock.calls.map((call) => call.this));
        assert.equal(owners.size, 1, 'wireEngine wraps the transcripts in exactly one FlooredRegistry, for the terminal and the desktop tab');
        assert.ok([...owners].every((owner) => owner instanceof FlooredRegistry));
        assert.ok(asked.mock.calls.length > 0, 'the floored registry wraps the transcripts wireEngine was given');
    } finally {
        floored.mock.restore();
        asked.mock.restore();
        store.close();
    }
});
