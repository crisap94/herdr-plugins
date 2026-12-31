import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { instant, must, parseDirectory, textOf, usdOf } from '@stateforge-labs/session-ledger';
import { Method, PROTOCOL } from '@stateforge-labs/herdr-sdk';
import { databaseFile, openStoreAt } from '#src/adapters/db/database.ts';
import { paneIdOf } from '#src/recap/domain/ids.ts';
import { AGENT_ENV } from '#src/wire/agent/contract.ts';
import { apiSocketPath } from '#src/wire/paths.ts';
import { cursor, recordOps } from '#test/db/support.ts';
import type { HarnessDirectory, HarnessList } from '#src/ports/harnesses.ts';
import { fakeRuntime } from '#test/fakes/harness-runtime.ts';
import { SEED } from '#test/fakes/proposal-world.ts';
import { daemonHarness, type DaemonHarness } from '#test/support/daemon-harness.ts';
import { agentKind, tabId } from '#test/support/ids.ts';
import { renderRelayScript } from '#src/adapters/agent/relay-script.ts';
import { bundledSkills } from '#src/adapters/agent/skills.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { loadRelay, talkWith } from './relay-world.ts';

const TAB = 'w1:t1';
const PANE = 'w1:p1';
const SESSION = '00000000-0000-4000-8000-0000000000a1';
const MINUTE = 60_000;
const WITHIN = 15_000;
const EVERY = 25;

const CODEX_ONLY: HarnessDirectory = { available: () => Promise.resolve<HarnessList>({ kind: 'available', ids: [agentKind('codex')] }) };

const lane = {
    pane_id: PANE, tab_id: TAB, workspace_id: 'w1', agent: 'claude', agent_status: 'idle', cwd: '/work', foreground_cwd: '/work', terminal_title_stripped: 'orchestrator',
    agent_session: { source: 'claude', agent: 'claude', kind: 'id', value: SESSION },
};

function seeded(harness: DaemonHarness): void {
    const opened = openStoreAt(databaseFile(must(parseDirectory(harness.stateDir))));
    if (opened.kind === 'newer-store') {
        throw new Error('a fresh database is never newer');
    }
    recordOps(opened, {
        scope: tabId(TAB), at: instant(Date.now() - 30 * MINUTE), cause: 'requested', backend: textOf('claude'), language: textOf('en'), costUsd: usdOf(0), error: null,
        sessions: [cursor(PANE)], tasks: [{ id: textOf('t1'), name: textOf('Login'), sessions: [paneIdOf(PANE)] }], ops: [{ task: textOf('t1'), ops: SEED }],
    });
    opened.close();
}


const SNAPSHOT = {
    type: 'session_snapshot',
    snapshot: { agents: [lane], layouts: [], panes: [{ pane_id: PANE, tab_id: TAB, workspace_id: 'w1' }], protocol: PROTOCOL, tabs: [{ tab_id: TAB, workspace_id: 'w1' }], version: '0', workspaces: [{ workspace_id: 'w1' }] },
};

async function untilTrue(what: string, probe: () => boolean): Promise<void> {
    const deadline = Date.now() + WITHIN;
    while (!probe()) {
        if (Date.now() > deadline) {
            throw new Error(`timed out: ${what}`);
        }
        await new Promise<void>((resolve) => { setTimeout(resolve, EVERY); });
    }
}

function resultOf(reply: Record<string, unknown> | undefined): unknown {
    assert.ok(reply !== undefined);
    return reply['result'];
}

const ask = (id: number, method: string, params: object = {}): string => `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`;

const replyOf = (replies: readonly Record<string, unknown>[], id: number): Record<string, unknown> | undefined =>
    replies.find((reply) => reply['id'] === id);

test('the daemon serves the four skills to the lane over the relay and the route, and a caller that is no lane gets them too', async () => {
    const harness = await daemonHarness({
        env: { TAB_RECAP_HOSTS: 'terminal', TAB_RECAP_AGENT_TOOLS: 'on', TAB_RECAP_SESSION_SCOPES: 'off', TAB_RECAP_REVIEW_BY: 'codex', TAB_RECAP_REVIEW_MODEL: 'gpt-test', TAB_RECAP_REVIEW_EFFORT: 'medium' },
        runtime: fakeRuntime({ scripts: { codex: [] } }),
        harnesses: CODEX_ONLY,
    });
    const folder = mkdtempSync(join(tmpdir(), 'agent-skills-e2e-'));
    try {
        harness.herdr.reply(Method.SessionSnapshot, SNAPSHOT as never);
        seeded(harness);
        const daemon = await harness.boot();
        await daemon.awaitLog(/daemon \d+ up/);
        await untilTrue('the daemon watches the lane', () => harness.herdr.requests().some((request) => request.method === 'events.subscribe' && JSON.stringify(request.params).includes(`"pane_id":"${PANE}"`)));
        const socketPath = apiSocketPath(daemon.root);
        const relay = await loadRelay(folder, socketPath, null);
        const env = { [AGENT_ENV.pane]: PANE, [AGENT_ENV.session]: SESSION };
        const replies = await talkWith(relay, socketPath, [ask(1, 'skills/list'), ask(2, 'resources/read', { uri: 'skill://catch-up/SKILL.md' })], env);
        const listed = replyOf(replies, 1);
        const read = replyOf(replies, 2);
        const entries = (resultOf(listed) as { skills: { frontmatter: { name: string }; resources: { digest: string; size: number }[] }[] }).skills;
        assert.deepEqual(entries.map((entry) => entry.frontmatter.name).toSorted(), ['catch-up', 'checkpoint', 'troubleshoot', 'working-memory']);
        const served = bundledSkills().served().find((skill) => skill.name === 'catch-up');
        const text = (resultOf(read) as { contents: { text: string }[] }).contents[0]?.text;
        assert.equal(text, served?.text);
        assert.equal(entries.find((entry) => entry.frontmatter.name === 'catch-up')?.resources[0]?.digest, served?.digest);
        const strangerReplies = await talkWith(relay, socketPath, [ask(3, 'skills/list'), ask(4, 'skills/get', { uri: 'skill://catch-up/SKILL.md' })], { [AGENT_ENV.pane]: 'w9:p9', [AGENT_ENV.session]: 'ffffffff-0000-4000-8000-0000000000ff' });
        const stranger = replyOf(strangerReplies, 3);
        const missing = replyOf(strangerReplies, 4);
        assert.equal((resultOf(stranger) as { skills: unknown[] }).skills.length, 4);
        assert.equal((resultOf(missing) as { skill: { uri: string } }).skill.uri, 'skill://catch-up/SKILL.md');
    } finally {
        rmSync(folder, { recursive: true, force: true });
        await harness.close();
    }
});

test('at start the daemon rewrites a stale relay file atomically at mode 0600, and leaves a current one and an absent one alone', async () => {
    const stale = await daemonHarness({ env: { TAB_RECAP_HOSTS: 'terminal', TAB_RECAP_AGENT_TOOLS: 'on', TAB_RECAP_SESSION_SCOPES: 'off' }, runtime: fakeRuntime({ scripts: { codex: [] } }), harnesses: CODEX_ONLY });
    try {
        const file = join(stale.stateDir, 'agent-mcp-claude.mjs');
        writeFileSync(file, 'export const old = 1;\n');
        chmodSync(file, 0o644);
        const daemon = await stale.boot();
        await daemon.awaitLog(/daemon \d+ up/);
        const expected = renderRelayScript(fsPathOf(apiSocketPath(daemon.root)), 'claude');
        assert.equal(readFileSync(file, 'utf8'), expected);
        assert.equal(statSync(file).mode & 0o777, 0o600);
    } finally {
        await stale.close();
    }
    const current = await daemonHarness({ env: { TAB_RECAP_HOSTS: 'terminal', TAB_RECAP_AGENT_TOOLS: 'on', TAB_RECAP_SESSION_SCOPES: 'off' }, runtime: fakeRuntime({ scripts: { codex: [] } }), harnesses: CODEX_ONLY });
    try {
        const file = join(current.stateDir, 'agent-mcp-claude.mjs');
        writeFileSync(file, renderRelayScript(fsPathOf(apiSocketPath(current.stateDir)), 'claude'), { mode: 0o600 });
        const before = statSync(file).mtimeMs;
        const daemon = await current.boot();
        await daemon.awaitLog(/daemon \d+ up/);
        assert.equal(statSync(file).mtimeMs, before);
    } finally {
        await current.close();
    }
    const absent = await daemonHarness({ env: { TAB_RECAP_HOSTS: 'terminal', TAB_RECAP_AGENT_TOOLS: 'on', TAB_RECAP_SESSION_SCOPES: 'off' }, runtime: fakeRuntime({ scripts: { codex: [] } }), harnesses: CODEX_ONLY });
    try {
        const daemon = await absent.boot();
        await daemon.awaitLog(/daemon \d+ up/);
        assert.equal(existsSync(join(absent.stateDir, 'agent-mcp-claude.mjs')), false);
    } finally {
        await absent.close();
    }
});

test('with the agent tools off the daemon leaves a relay file as it is', async () => {
    const off = await daemonHarness({ env: { TAB_RECAP_HOSTS: 'terminal', TAB_RECAP_SESSION_SCOPES: 'off' } });
    try {
        const file = join(off.stateDir, 'agent-mcp-claude.mjs');
        writeFileSync(file, 'export const old = 1;\n');
        const daemon = await off.boot();
        await daemon.awaitLog(/daemon \d+ up/);
        assert.equal(readFileSync(file, 'utf8'), 'export const old = 1;\n');
    } finally {
        await off.close();
    }
});
