import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { instant, must, parseDirectory, textOf, usdOf } from '@stateforge-labs/session-ledger';
import { Method, PROTOCOL } from '@stateforge-labs/herdr-sdk';
import { fakeOutput } from '@stateforge-labs/harness-adapters/testing';
import { databaseFile, openStoreAt } from '#src/adapters/db/database.ts';
import { paneIdOf } from '#src/recap/domain/ids.ts';
import { AGENT_ENV } from '#src/wire/agent/contract.ts';
import { hooksSocketPath } from '#src/wire/paths.ts';
import { cursor, recordOps } from '#test/db/support.ts';
import type { HarnessDirectory, HarnessList } from '#src/ports/harnesses.ts';
import { fakeRuntime } from '#test/fakes/harness-runtime.ts';
import { SEED, said } from '#test/fakes/proposal-world.ts';
import { daemonHarness, type DaemonHarness } from '#test/support/daemon-harness.ts';
import { agentKind, tabId } from '#test/support/ids.ts';
import { loadRelay, talkWith } from './relay-world.ts';

const TAB = 'w1:t1';
const PANE = 'w1:p1';
const SESSION = '00000000-0000-4000-8000-0000000000a1';
const NEEDS = 'Which branch should the release ship from?';
const NEXT = 'Write the migration for sessions';
const MINUTE = 60_000;
const WITHIN = 15_000;
const EVERY = 25;
const ACCEPTED = 'The operator answered it: release/2.1.';
const REJECTED = 'Nothing in the last turns shows the migration was written.';

interface Tooled {
    readonly text: string;
    readonly isError: boolean;
}

interface FactRow {
    readonly state: string;
    readonly closed_why: string | null;
}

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

const factNamed = (harness: DaemonHarness, text: string): FactRow | undefined => {
    const db = new Database(join(harness.stateDir, 'tab-recap.db'), { readonly: true });
    try {
        return db.prepare('SELECT state, closed_why FROM fact WHERE text = ?').get(text) as FactRow | null ?? undefined;
    } finally {
        db.close();
    }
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

test('the agent reads its ledger over the relay and the route, a proposal the review accepts closes the fact with the proposed reason, and one it rejects leaves the fact open with the reason', async () => {
    const harness = await daemonHarness({
        env: { TAB_RECAP_HOSTS: 'terminal', TAB_RECAP_AGENT_TOOLS: 'on', TAB_RECAP_SESSION_SCOPES: 'off', TAB_RECAP_REVIEW_BY: 'codex', TAB_RECAP_REVIEW_MODEL: 'gpt-test', TAB_RECAP_REVIEW_EFFORT: 'medium' },
        runtime: fakeRuntime({ scripts: { codex: [fakeOutput({ text: said('accepted', ACCEPTED) }), fakeOutput({ text: said('rejected', REJECTED) })] } }),
        harnesses: CODEX_ONLY,
    });
    const folder = mkdtempSync(join(tmpdir(), 'agent-e2e-'));
    try {
        harness.herdr.reply(Method.SessionSnapshot, {
            type: 'session_snapshot',
            snapshot: { agents: [lane], layouts: [], panes: [{ pane_id: PANE, tab_id: TAB, workspace_id: 'w1' }], protocol: PROTOCOL, tabs: [{ tab_id: TAB, workspace_id: 'w1' }], version: '0', workspaces: [{ workspace_id: 'w1' }] },
        } as never);
        seeded(harness);
        const daemon = await harness.boot();
        await daemon.awaitLog(/slot hooks on/);
        await untilTrue('the daemon watches the lane', () => harness.herdr.requests().some((request) => request.method === 'events.subscribe' && JSON.stringify(request.params).includes(`"pane_id":"${PANE}"`)));
        const socketPath = hooksSocketPath(daemon.root);
        const relay = await loadRelay(folder, socketPath, null);
        const env = { [AGENT_ENV.pane]: PANE, [AGENT_ENV.session]: SESSION };
        let next = 0;
        const call = async (tool: string, args: Record<string, unknown>): Promise<Tooled> => {
            next += 1;
            const [reply] = await talkWith(relay, socketPath, [`${JSON.stringify({ jsonrpc: '2.0', id: next, method: 'tools/call', params: { name: tool, arguments: args } })}\n`], env);
            const result = reply?.['result'] as { content: { text: string }[]; isError: boolean };
            return { text: result.content[0]?.text ?? '', isError: result.isError };
        };
        const listed = await talkWith(relay, socketPath, [`${JSON.stringify({ jsonrpc: '2.0', id: 100, method: 'tools/list' })}\n`], env);
        const listing = listed[0]?.['result'] as { tools: { name: string }[] };
        const names = listing.tools.map((tool) => tool.name);
        assert.deepEqual(names, ['recap_open', 'recap_search', 'recap_propose_close', 'recap_propose_add', 'recap_proposals']);

        const opened = await call('recap_open', {});
        assert.equal(opened.isError, false, opened.text);
        const shortOf = (text: string): string => {
            const found = new RegExp(`(#[0-9a-f]{6,16})[^\\n]*${text.slice(0, 20)}`, 'u').exec(opened.text);
            assert.ok(found?.[1] !== undefined, `the notes name "${text}" by a short id: ${opened.text}`);
            return found[1];
        };

        const accepted = await call('recap_propose_close', { fact: shortOf(NEEDS), why: 'answered', argument: 'The operator said to ship from release/2.1.' });
        assert.equal(accepted.isError, false, accepted.text);
        assert.match(accepted.text, /accepted/u);
        assert.ok(accepted.text.includes(ACCEPTED), accepted.text);
        assert.deepEqual(factNamed(harness, NEEDS), { state: 'closed', closed_why: 'answered' });

        const rejected = await call('recap_propose_close', { fact: shortOf(NEXT), why: 'done', argument: 'I wrote it.' });
        assert.match(rejected.text, /rejected/u);
        assert.ok(rejected.text.includes(REJECTED), rejected.text);
        assert.deepEqual(factNamed(harness, NEXT), { state: 'open', closed_why: null });

        const listedProposals = await call('recap_proposals', {});
        assert.match(listedProposals.text, /accepted/u);
        assert.match(listedProposals.text, /rejected/u);
    } finally {
        rmSync(folder, { recursive: true, force: true });
        await harness.close();
    }
});

test('with the setting off there is no agent slot and the hook endpoint has no agent route', async () => {
    const harness = await daemonHarness({ env: { TAB_RECAP_HOSTS: 'terminal', TAB_RECAP_SESSION_SCOPES: 'off' } });
    const folder = mkdtempSync(join(tmpdir(), 'agent-e2e-'));
    try {
        const daemon = await harness.boot();
        await daemon.awaitLog(/slot hooks on/);
        assert.ok(!daemon.log().includes('slot agent on'));
        const socketPath = hooksSocketPath(daemon.root);
        const relay = await loadRelay(folder, socketPath, null);
        const [reply] = await talkWith(relay, socketPath, [`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recap_open', arguments: {} } })}\n`], { [AGENT_ENV.pane]: PANE, [AGENT_ENV.session]: SESSION });
        const result = reply?.['result'] as { content: { text: string }[]; isError: boolean };
        assert.equal(result.isError, true);
    } finally {
        rmSync(folder, { recursive: true, force: true });
        await harness.close();
    }
});

test('with TAB_RECAP_REVIEW_BY off, a proposal gets a final answer that the review is off', async () => {
    const harness = await daemonHarness({
        env: { TAB_RECAP_HOSTS: 'terminal', TAB_RECAP_AGENT_TOOLS: 'on', TAB_RECAP_SESSION_SCOPES: 'off', TAB_RECAP_REVIEW_BY: 'off' },
        runtime: fakeRuntime({ scripts: { codex: [] } }),
        harnesses: CODEX_ONLY,
    });
    const folder = mkdtempSync(join(tmpdir(), 'agent-e2e-'));
    try {
        harness.herdr.reply(Method.SessionSnapshot, {
            type: 'session_snapshot',
            snapshot: { agents: [lane], layouts: [], panes: [{ pane_id: PANE, tab_id: TAB, workspace_id: 'w1' }], protocol: PROTOCOL, tabs: [{ tab_id: TAB, workspace_id: 'w1' }], version: '0', workspaces: [{ workspace_id: 'w1' }] },
        } as never);
        seeded(harness);
        const daemon = await harness.boot();
        await daemon.awaitLog(/slot hooks on/);
        await untilTrue('the daemon watches the lane', () => harness.herdr.requests().some((request) => request.method === 'events.subscribe' && JSON.stringify(request.params).includes(`"pane_id":"${PANE}"`)));
        const socketPath = hooksSocketPath(daemon.root);
        const relay = await loadRelay(folder, socketPath, null);
        const env = { [AGENT_ENV.pane]: PANE, [AGENT_ENV.session]: SESSION };
        const [reply] = await talkWith(relay, socketPath, [`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recap_propose_add', arguments: { section: 'next', text: 'Tag the release', argument: 'It follows the merge.' } } })}\n`], env);
        const result = reply?.['result'] as { content: { text: string }[]; isError: boolean };
        assert.equal(result.isError, true);
        assert.ok(result.content[0]?.text.includes('off on this machine'), result.content[0]?.text);
        assert.ok(!/try again/iu.test(result.content[0]?.text ?? ''), result.content[0]?.text);
    } finally {
        rmSync(folder, { recursive: true, force: true });
        await harness.close();
    }
});
