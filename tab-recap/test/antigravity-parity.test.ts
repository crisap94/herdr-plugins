import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { countOf, isUnknown, must, parseDirectory, parseText, textOf, UNREAD } from '@stateforge-labs/session-ledger';
import type { Board } from '#src/recap/domain/board.ts';
import type { HeldSession } from '#src/recap/domain/held-sessions.ts';
import type { ScopeId, SessionKey } from '#src/recap/domain/ids.ts';
import type { FollowedSession } from '#src/recap/domain/lane.ts';
import { BoardCallers } from '#src/adapters/agent/callers.ts';
import { compactionPlanner } from '#src/adapters/capability/compaction-plans.ts';
import { handoffPlanner } from '#src/adapters/capability/handoff-plans.ts';
import { AntigravityTranscripts, extractAntigravityOf } from '#src/adapters/transcripts/antigravity/transcripts.ts';
import { daemonTranscriptRegistry, replayKindOfPath, replayTranscriptRegistry } from '#src/adapters/transcripts/registry.ts';
import { configOf } from '#src/daemon/config-of.ts';
import { MAKERS } from '#src/daemon/harness-makers.ts';
import { parseFsPath } from '#src/recap/domain/fs-path.ts';
import { parseAgentKind, parseSessionId } from '#src/recap/domain/ids.ts';
import type { ScreenReader, ScreenOutcome } from '#src/ports/screens.ts';
import { boardOf, laneOf } from '#test/agent/agent-world.ts';
import { paneId } from '#test/support/ids.ts';
import { ask, choice, fakeOutput, fakeRuntime } from '#test/fakes/harness-runtime.ts';
import type { PolicedRuntime } from '#test/fakes/harness-runtime.ts';

const CONV_ID = '00000000-0000-4000-8000-0000000000a7';
const WORKSPACE = '/work/demo-app';

function createTempAntigravity(root: string): { readonly appRoot: string; readonly dbPath: string; readonly transcriptPath: string } {
    const appRoot = join(root, '.gemini', 'antigravity');
    const logDir = join(appRoot, 'brain', CONV_ID, '.system_generated', 'logs');
    mkdirSync(logDir, { recursive: true });
    const dbPath = join(appRoot, 'conversation_summaries.db');
    const db = new Database(dbPath);
    db.exec(`CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY, title TEXT, preview TEXT, step_count INTEGER,
        last_modified_time TEXT, workspace_uris TEXT, status TEXT, source TEXT,
        parent_conversation_id TEXT, agent_name TEXT, not_fully_idle INTEGER, killed INTEGER
    )`);
    db.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
        CONV_ID, 'Antigravity demo', 'Fix parser', 3, '2026-12-30T10:00:00Z',
        JSON.stringify([`file://${WORKSPACE}`]), 'CASCADE_RUN_STATUS_IDLE', 'chat', '', '', 0, 0,
    );
    db.close();

    const transcriptPath = join(logDir, 'transcript.jsonl');
    const lines = [
        JSON.stringify({ step_index: 0, type: 'USER_INPUT', source: 'USER_EXPLICIT', status: 'DONE', created_at: '2026-12-30T10:00:00Z', content: '<USER_REQUEST>\nFix the parser\n</USER_REQUEST>' }),
        JSON.stringify({
            step_index: 1, type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE',
            created_at: '2026-12-30T10:00:01Z', content: 'Inspecting parser now.', model: 'gemini-2.5-pro',
            input_tokens: 1200, output_tokens: 80, cache_read_tokens: 300,
            tool_calls: [{ name: 'read_file', args: { Path: JSON.stringify('/work/demo-app/src/parser.ts') } }],
        }),
        JSON.stringify({ step_index: 2, type: 'GENERIC', source: 'SYSTEM', status: 'RUNNING', created_at: '2026-12-30T10:00:02Z', content: 'background task started: task id: bg-42' }),
    ];
    writeFileSync(transcriptPath, `${lines.join('\n')}\n`, 'utf8');
    return { appRoot, dbPath, transcriptPath };
}

async function verifyTranscript(appRoot: string, dbPath: string, transcriptPath: string, agLane: FollowedSession): Promise<void> {
    const reader = new AntigravityTranscripts({
        roots: [must(parseFsPath(join(appRoot, 'brain')))],
        storePaths: [must(parseFsPath(dbPath))],
    });
    const located = await reader.locate({
        scope: agLane.tab, key: agLane.pane, agent: agLane.agent, workspace: agLane.workspace,
        status: agLane.status, cwd: must(parseDirectory(WORKSPACE)), session: null, title: null, since: null,
    });
    assert.equal(located.kind, 'located');
    assert.equal(located.source, transcriptPath);

    const chunk = await reader.read(located.source, UNREAD, countOf(65_536));
    assert.equal(chunk.kind, 'chunk');
    assert.equal(chunk.lastPrompt, 'Fix the parser');
    assert.equal(chunk.entries.length, 3);
    const tool = chunk.entries[2];
    assert.ok(tool !== undefined);
    assert.equal(chunk.entries[0]?.role, 'user');
    assert.equal(chunk.entries[1]?.role, 'agent');
    assert.equal(tool.role, 'tool');
    assert.equal(tool.kind, 'read');
    assert.equal(tool.text, '/work/demo-app/src/parser.ts');

    const prompt = await reader.latestPrompt(located.source, countOf(65_536));
    assert.equal(prompt.kind, 'prompt');
    assert.equal(prompt.text, 'Fix the parser');

    const observed = await reader.observed(located.source, countOf(65_536));
    assert.equal(observed.kind, 'observed');
    assert.ok(observed.observed !== null);
    assert.equal(observed.observed.tokens, 1500);
    assert.equal(observed.observed.model, 'gemini-2.5-pro');
    assert.equal(observed.observed.window, 1_048_576);

    assert.equal(reader.inFlight.kind, 'supported');
    const flight = await reader.inFlight.read(located.source, countOf(65_536));
    assert.equal(flight.kind, 'in-flight');
    assert.equal(flight.count, 0);
    assert.equal(flight.background.length, 1);
    assert.equal(flight.background[0]?.label, 'bg-42');
}

async function verifyRegistriesAndCallers(root: string, transcriptPath: string, agLane: FollowedSession): Promise<void> {
    const screens: ScreenReader = { readScreen: async (): Promise<ScreenOutcome> => ({ kind: 'screen', text: textOf(''), revision: countOf(1), truncated: 'absent' }) };
    const daemon = daemonTranscriptRegistry(screens, () => 'present');
    const replay = replayTranscriptRegistry();
    const agKind = must(parseAgentKind('antigravity'));
    assert.equal(daemon.exact(agKind)?.agent, 'antigravity');
    assert.equal(replay.exact(agKind)?.agent, 'antigravity');
    assert.equal(replayKindOfPath(null, must(parseFsPath(transcriptPath))), 'antigravity');
    assert.equal(compactionPlanner.forKind(agKind, textOf('')).kind, 'unsupported');
    assert.equal(handoffPlanner.forKind(agKind).kind, 'unsupported');

    const base = fakeRuntime({ scripts: { antigravity: [fakeOutput({ text: 'ok' })] } });
    const runtime: PolicedRuntime = {
        ...base,
        policyNotice: (target, mode) => (target === 'antigravity' && mode === 'login-store' ? { harness: target, mode: 'login-store', quotes: [], retrievedAt: 'now' } : null),
    };
    const offCfg = configOf(() => undefined, must(parseFsPath(root))).loadSettings();
    const refused = await MAKERS.antigravity(offCfg, must(parseDirectory('/work')), runtime).run(ask('do', 'in'), choice('', 'low'));
    assert.ok(isUnknown(refused) && refused.why.why === 'failed' && refused.why.detail.includes('TAB_RECAP_ANTIGRAVITY_POLICY_ACK'));
    const onCfg = configOf((k) => (k === 'TAB_RECAP_ANTIGRAVITY_POLICY_ACK' ? must(parseText('on')) : undefined), must(parseFsPath(root))).loadSettings();
    const ran = await MAKERS.antigravity(onCfg, must(parseDirectory('/work')), runtime).run(ask('do', 'in'), choice('', 'low'));
    assert.equal(ran.kind, 'ran');

    const callers = new BoardCallers({
        board: (): Board => boardOf(agLane),
        targets: { targetOf: (view: ScopeId, each: FollowedSession): { readonly scope: ScopeId; readonly key: SessionKey } => ({ scope: view, key: each.pane }) },
        held: { heldBy: (): readonly HeldSession[] => [] },
    });
    const resolved = callers.resolve({ harness: 'antigravity', pane: paneId('w1:p9'), session: must(parseSessionId(CONV_ID)) });
    assert.equal(resolved.kind, 'caller');
    assert.equal(resolved.sessionCheck, 'matched');
}

test('Antigravity end-to-end: store -> locate -> read -> observed -> in-flight -> registries -> MAKERS -> BoardCallers', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ag-parity-'));
    try {
        const { appRoot, dbPath, transcriptPath } = createTempAntigravity(root);
        const agLane = laneOf('w1:p9', 'w1:t7', CONV_ID, 'antigravity');
        await verifyTranscript(appRoot, dbPath, transcriptPath, agLane);
        await verifyRegistriesAndCallers(root, transcriptPath, agLane);
        const memChunk = extractAntigravityOf([
            textOf(JSON.stringify({ step_index: 0, type: 'USER_INPUT', source: 'USER_EXPLICIT', status: 'DONE', created_at: '2026-12-30T10:00:00Z', content: '<USER_REQUEST>\n<memory ref="fct_1">recalled fact</memory>\n</USER_REQUEST>' })),
            textOf(JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', created_at: '2026-12-30T10:00:01Z', content: '', tool_calls: [{ name: 'tab_recap_memory_recall', args: { query: 'auth' } }] })),
        ]);
        assert.deepEqual(memChunk.entries.map((entry) => entry.kind), ['memory', 'memory']);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
