import { runsOf as storedRunsOf, storeRead } from '#test/db/support.ts';
import { checkedLedger, checkedRecords } from '#src/ports/guarded-reads.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ClaudeTranscripts } from '#src/adapters/transcripts/claude/transcripts.ts';
import { scratchStore } from '#src/adapters/db/scratch.ts';
import type { Store } from '#src/adapters/db/database.ts';
import { capabilityWording } from '@stateforge-labs/session-ledger';
import { TranscriptRegistry } from '@stateforge-labs/session-ledger';
import { legacyCreateEngine as createEngine } from '@stateforge-labs/session-ledger';
import type { ScopeId } from '@stateforge-labs/session-ledger';
import type { LegacyEngine as Engine, LegacyFollowedSession as FollowedSession } from '@stateforge-labs/session-ledger';
import { tabId } from '#test/support/ids.ts';
import { laneFrom } from '#src/recap/domain/lane.ts';
import { instant } from '@stateforge-labs/session-ledger';
import type { Instant } from '@stateforge-labs/session-ledger';
import { FULL_WRITER_VIEW } from '@stateforge-labs/session-ledger';
import { NO_REPOS } from '#test/support.ts';
import { goldenWriter as writer } from '@stateforge-labs/session-ledger/testkit';
import { mintFactId } from '#src/adapters/db/ledger-rows.ts';
import { brand } from '@stateforge-labs/session-ledger';
import type { Text, LegacyWriter as Writer } from '@stateforge-labs/session-ledger';
import { parseText } from '@stateforge-labs/session-ledger';
import { must } from '@stateforge-labs/session-ledger';
import { tabIdOf } from '#src/recap/domain/ids.ts';
import { fsPathOf } from '#test/fakes/transcript-lines.ts';
import { seenLane } from '#test/support/seen.ts';
import { seatOf } from '#src/recap/domain/lane.ts';


const TURNS = readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'replay-claude.jsonl'), 'utf8').split('\n').filter((line) => line !== '');
const SESSION = '735c1db2-0000-4000-8000-000000000001';

const timeOf = (line: string): number => Date.parse((JSON.parse(line) as { timestamp: string }).timestamp);

interface Host {
    readonly engine: Engine;
    readonly session: FollowedSession;
    readonly scope: ScopeId;
    readonly clock: { now: number };
}

function hostOver(projects: string, store: Store, clock: { now: number }, summarizer: Writer): Host {
    const reader = new ClaudeTranscripts(fsPathOf(projects));
    const scope = tabId('moved:t1');
    const session = seatOf(laneFrom(seenLane({ paneId: 'moved:p1', tabId: String(scope), workspaceId: 'moved', agent: reader.agent, session: SESSION })));
    const engine = createEngine({
        source: { transcripts: new TranscriptRegistry(new Map([[reader.agent, reader]]), null, (kind) => capabilityWording('history-unavailable', must(parseText(kind)))) },
        store: { records: checkedRecords(store.records), ledger: checkedLedger(store.ledger) },
        models: { summarizer: () => summarizer },
        environment: { clock: { now: (): Instant => instant(clock.now) }, repos: NO_REPOS, mint: mintFactId, log: () => undefined },
        settings: { language: (): Text => brand<string, 'Text'>('en'), writerView: () => FULL_WRITER_VIEW },
    });
    return { engine, session, scope, clock };
}

const grow = (host: Host, file: string, lines: readonly string[]): void => {
    appendFileSync(file, lines.map((line) => `${line}\n`).join(''));
    host.clock.now = Math.max(host.clock.now + 1, ...lines.map(timeOf));
};

const runsOf = (store: Store, host: Host): number => storedRunsOf(store.inputs, { tab: String(host.scope), since: null, limit: 100, withInput: false }).length;

const factTextsOf = (store: Store, host: Host): readonly string[] => {
    const tasks = storeRead(store.records.readRecap(tabId(String(host.scope))))?.tasks ?? [];
    return tasks.flatMap((task) => storeRead(store.ledger.allOf({ scope: tabIdOf(String(host.scope)), key: task.id }))).map((fact) => fact.text).toSorted();
};

test('a session that moved to a worktree folder and back, then meets a restarted daemon, does not replay its old turns', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tab-recap-moved-'));
    const scratch = scratchStore();
    try {
        const projects = join(dir, 'projects');
        const first = join(projects, '-home-me-repo', `${SESSION}.jsonl`);
        const worktree = join(projects, '-home-me-repo--claude-worktrees-fit', `${SESSION}.jsonl`);
        mkdirSync(join(projects, '-home-me-repo'), { recursive: true });
        mkdirSync(join(projects, '-home-me-repo--claude-worktrees-fit'), { recursive: true });
        writeFileSync(first, '');
        const clock = { now: 1 };

        const { summarizer, seen } = writer();
        const before = hostOver(projects, scratch.store, clock, summarizer);
        before.engine.sessionStarted(before.scope, [before.session]);
        grow(before, first, TURNS.slice(0, 4));
        await before.engine.refresh(before.scope, [before.session]);

        renameSync(first, worktree);
        grow(before, worktree, TURNS.slice(4, 8));
        await before.engine.refresh(before.scope, [before.session]);
        const afterWorktree = [runsOf(scratch.store, before), factTextsOf(scratch.store, before), seen.length] as const;
        assert.ok(afterWorktree[2] >= 2, 'the turns of both folders reached the writer');

        renameSync(worktree, first);
        const restarted = hostOver(projects, scratch.store, clock, summarizer);
        for (let round = 0; round < 3; round += 1) await restarted.engine.refresh(restarted.scope, [restarted.session]);
        assert.deepEqual([runsOf(scratch.store, restarted), factTextsOf(scratch.store, restarted), seen.length], afterWorktree, 'the restarted daemon resumes at the furthest cursor and replays nothing');

        grow(restarted, first, TURNS.slice(8, 12));
        await restarted.engine.refresh(restarted.scope, [restarted.session]);
        assert.ok(seen.length > afterWorktree[2], 'a new turn still reaches the writer');
    } finally {
        scratch.dispose();
        rmSync(dir, { recursive: true, force: true });
    }
});
