import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { instant, must, parseDirectory, textOf, usdOf } from '@stateforge-labs/session-ledger';
import { Method, PROTOCOL } from '@stateforge-labs/herdr-sdk';
import { AGENT_HARNESSES, type AgentHarness } from '#src/adapters/agent/relay-script.ts';
import { databaseFile, openStoreAt } from '#src/adapters/db/database.ts';
import { paneIdOf } from '#src/recap/domain/ids.ts';
import { AGENT_ENV, AGENT_MCP_PATH, AGENT_TOOL_NAMES } from '#src/wire/agent/contract.ts';
import { HOOK_EVENTS } from '#src/wire/hooks/contract.ts';
import { apiSocketPath, hooksSocketPath } from '#src/wire/paths.ts';
import { ADD } from '#test/fakes/proposal-world.ts';
import { cursor, recordOps } from '#test/db/support.ts';
import { loadRelay, talkWith } from '#test/agent/relay-world.ts';
import { GUI_DIR, reset, world as modWorld } from '#test/gui/support/herdr.ts';
import { loadGui, storage } from '#test/gui/support/register.ts';
import { daemonHarness, type DaemonHarness } from '#test/support/daemon-harness.ts';
import { tabId } from '#test/support/ids.ts';

interface HttpReply {
    readonly status: number;
    readonly body: string;
}

interface Discovery {
    readonly port: number;
    readonly token: string;
    readonly pid: number;
    readonly startedAt: number;
}

interface ModClient {
    api: { forget(): void };
}

interface ModStore {
    Store: new () => {
        feed: { attach(): Promise<boolean> };
        indexFromApi(): Promise<{ rows: unknown[]; state: string } | null>;
    };
}

interface ModSettings {
    readSettings(): Promise<{ body: { settings: unknown[] } | null; failure: string | null }>;
}

const SESSIONS: Readonly<Record<AgentHarness, { readonly pane: string; readonly tab: string; readonly session: string; readonly fact: string }>> = {
    claude: { pane: 'w1:p1', tab: 'w1:t1', session: '00000000-0000-4000-8000-0000000000c1', fact: 'Claude goal verified over api.sock' },
    opencode: { pane: 'w1:p2', tab: 'w1:t2', session: 'ses_opencode_e2e', fact: 'OpenCode goal verified over api.sock' },
    antigravity: { pane: 'w1:p3', tab: 'w1:t3', session: '00000000-0000-4000-8000-0000000000a3', fact: 'Antigravity goal verified over api.sock' },
};

const HOOK_PAYLOADS: Readonly<Record<string, object>> = {
    claude: { hook_event_name: 'SessionStart', session_id: SESSIONS.claude.session, cwd: '/work' },
    codex: { hook_event_name: 'SessionStart', session_id: '00000000-0000-4000-8000-0000000000d4', cwd: '/work' },
    opencode: { hook_event_name: 'session.created', session_id: SESSIONS.opencode.session, cwd: '/work' },
    antigravity: { hook_event_name: 'SessionStart', session_id: SESSIONS.antigravity.session, workspacePaths: ['/work'] },
};

const requestUnix = (socketPath: string, method: 'GET' | 'POST', path: string, body?: string): Promise<HttpReply> =>
    new Promise((resolve, reject) => {
        const headers: Record<string, string | number> = { host: 'localhost' };
        if (body !== undefined) {
            headers['content-type'] = 'application/json';
            headers['content-length'] = Buffer.byteLength(body);
        }
        const req = request({ socketPath, method, path, headers }, (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('end', () => { resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }); });
            res.on('error', reject);
        });
        req.on('error', reject);
        req.end(body);
    });

const requestTcp = (port: number, token: string, method: 'GET' | 'POST', path: string, body?: string): Promise<HttpReply> =>
    new Promise((resolve, reject) => {
        const headers: Record<string, string | number> = { host: `127.0.0.1:${port}`, 'x-auth-token': token };
        if (body !== undefined) {
            headers['content-type'] = 'application/json';
            headers['content-length'] = Buffer.byteLength(body);
        }
        const req = request({ host: '127.0.0.1', port, method, path, headers, agent: false }, (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('end', () => { resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }); });
            res.on('error', reject);
        });
        req.on('error', reject);
        req.end(body);
    });

function seedAllHarnesses(harness: DaemonHarness): void {
    const opened = openStoreAt(databaseFile(must(parseDirectory(harness.stateDir))));
    if (opened.kind === 'newer-store') {
        throw new Error('a fresh database is never newer');
    }
    const at = instant(Date.now() - 60_000);
    for (const kind of AGENT_HARNESSES) {
        const row = SESSIONS[kind];
        recordOps(opened, {
            scope: tabId(row.tab),
            at,
            cause: 'requested',
            backend: textOf(kind),
            language: textOf('en'),
            costUsd: usdOf(0),
            error: null,
            sessions: [cursor(row.pane)],
            tasks: [{ id: textOf(`t-${kind}`), name: textOf(kind), sessions: [paneIdOf(row.pane)] }],
            ops: [{ task: textOf(`t-${kind}`), ops: [ADD('goal', row.fact)] }],
        });
    }
    opened.close();
}

async function waitForWatch(harness: DaemonHarness, panes: readonly string[]): Promise<void> {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
        const seen = harness.herdr.requests().filter((entry) => entry.method === 'events.subscribe').map((entry) => JSON.stringify(entry.params)).join('\n');
        if (panes.every((pane) => seen.includes(`"pane_id":"${pane}"`))) {
            return;
        }
        await new Promise<void>((resolve) => { setTimeout(resolve, 25); });
    }
    const seen = harness.herdr.requests().filter((entry) => entry.method === 'events.subscribe').map((entry) => JSON.stringify(entry.params)).join('\n');
    throw new Error(`timed out waiting for daemon to watch all harness lanes; seen:\n${seen}`);
}

const replyById = (replies: readonly Record<string, unknown>[], id: number): Record<string, unknown> => {
    const found = replies.find((entry) => entry['id'] === id);
    assert.ok(found !== undefined, `missing JSON-RPC reply for id ${id}`);
    return found;
};

async function checkHooks(hooksSock: string): Promise<void> {
    for (const hookHarness of Object.keys(HOOK_EVENTS)) {
        const payload = HOOK_PAYLOADS[hookHarness];
        assert.ok(payload !== undefined, hookHarness);
        const hookReply = await requestUnix(hooksSock, 'POST', `/hook/${hookHarness}`, JSON.stringify(payload));
        assert.notEqual(hookReply.status, 404, hookHarness);
        assert.notEqual(hookReply.status, 500, hookHarness);
    }
    const deadHookMcp = await requestUnix(hooksSock, 'POST', '/agent/mcp', JSON.stringify({ kind: 'list', caller: { harness: 'claude', pane: 'w1:p1', session: SESSIONS.claude.session } }));
    assert.equal(deadHookMcp.status, 404);
}

const BOARD_HARNESSES: readonly AgentHarness[] = ['claude', 'opencode'];

async function checkRelays(relayDir: string, apiSock: string): Promise<void> {
    for (const kind of AGENT_HARNESSES) {
        const row = SESSIONS[kind];
        const relay = await loadRelay(relayDir, apiSock, null, kind);
        const env = { [AGENT_ENV.pane]: row.pane, [AGENT_ENV.session]: row.session };
        const replies = await talkWith(relay, apiSock, [
            `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })}\n`,
            `${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'recap_open', arguments: {} } })}\n`,
            `${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'skills/list' })}\n`,
        ], env);
        const listed = replyById(replies, 1)['result'] as { tools: { name: string }[] };
        assert.deepEqual(listed.tools.map((tool) => tool.name), [...AGENT_TOOL_NAMES], kind);
        const opened = replyById(replies, 2)['result'] as { content: { text: string }[]; isError: boolean };
        const text = opened.content[0]?.text ?? '';
        if (BOARD_HARNESSES.includes(kind)) {
            assert.equal(opened.isError, false, `${kind}: ${text}`);
            assert.ok(text.includes(row.fact), `${kind}: ${text}`);
        } else {
            assert.equal(opened.isError, true, `${kind}: ${text}`);
            assert.match(text, /follows no Claude Code lane/u, `${kind}: ${text}`);
        }
        const skills = replyById(replies, 3)['result'] as { skills: unknown[] };
        assert.equal(skills.skills.length, 4, kind);
    }
}

async function checkMod(discoveryRaw: string): Promise<void> {
    const modClient = await loadGui<ModClient>('api.js');
    const modStore = await loadGui<ModStore>('store.js');
    const modSettings = await loadGui<ModSettings>('settings.js');
    modWorld.files.set(`${GUI_DIR}/api.json`, discoveryRaw);
    modClient.api.forget();
    const store = new modStore.Store();
    assert.equal(await store.feed.attach(), true);
    assert.equal((await store.indexFromApi())?.state, 'ready');
    const read = await modSettings.readSettings();
    assert.equal(read.failure, null);
    assert.ok((read.body?.settings.length ?? 0) > 0);
}

test('sources -> daemon -> /api/v1/ serves thin CLI, all MCP harness relays over api.sock, and the herdr-app mod over TCP', async () => {
    reset();
    storage.map.clear();
    const harness = await daemonHarness({
        env: { TAB_RECAP_HOSTS: 'terminal', TAB_RECAP_AGENT_TOOLS: 'on', TAB_RECAP_SESSION_SCOPES: 'off', TAB_RECAP_LOCALE: 'en', HERDR_TAB_ID: SESSIONS.claude.tab },
    });
    const relayDir = mkdtempSync(join(tmpdir(), 'api-data-flow-'));
    try {
        const agents = AGENT_HARNESSES.map((kind) => {
            const row = SESSIONS[kind];
            return {
                pane_id: row.pane,
                tab_id: row.tab,
                workspace_id: 'w1',
                agent: kind,
                agent_status: 'idle',
                cwd: '/work',
                foreground_cwd: '/work',
                terminal_title_stripped: kind,
                agent_session: { source: kind, agent: kind, kind: 'id', value: row.session },
            };
        });
        const panes = AGENT_HARNESSES.map((kind) => ({ pane_id: SESSIONS[kind].pane, tab_id: SESSIONS[kind].tab, workspace_id: 'w1' }));
        const tabs = AGENT_HARNESSES.map((kind) => ({ tab_id: SESSIONS[kind].tab, workspace_id: 'w1' }));
        harness.herdr.reply(Method.SessionSnapshot, {
            type: 'session_snapshot',
            snapshot: { agents, layouts: [], panes, protocol: PROTOCOL, tabs, version: '0', workspaces: [{ workspace_id: 'w1' }] },
        } as never);
        seedAllHarnesses(harness);

        const daemon = await harness.boot();
        await daemon.awaitLog(/daemon \d+ up/);
        await daemon.awaitLog(/slot hooks on/);
        await waitForWatch(harness, BOARD_HARNESSES.map((kind) => SESSIONS[kind].pane));

        await checkHooks(hooksSocketPath(daemon.root));
        const apiSock = apiSocketPath(daemon.root);
        const health = JSON.parse((await requestUnix(apiSock, 'GET', '/api/v1/health/')).body) as { isOk: boolean; features: string[] };
        assert.equal(health.isOk, true);
        assert.equal(health.features.includes('agent'), true);

        const discoveryFile = join(daemon.root, 'desktop', 'gui', 'api.json');
        assert.equal(existsSync(discoveryFile), true);
        const discoveryRaw = readFileSync(discoveryFile, 'utf8');
        const discovery = JSON.parse(discoveryRaw) as Discovery;
        const tcpAgent = await requestTcp(discovery.port, discovery.token, 'POST', AGENT_MCP_PATH, JSON.stringify({ kind: 'list', caller: { harness: 'claude', pane: 'w1:p1', session: SESSIONS.claude.session } }));
        assert.equal(tcpAgent.status, 404);

        const status = await harness.command('status');
        assert.equal(status.code, 0, status.stderr);
        assert.match(status.stdout, /daemon/u);
        const refresh = await harness.command('refresh');
        assert.equal(refresh.code, 0, refresh.stderr);

        await checkRelays(relayDir, apiSock);
        await checkMod(discoveryRaw);
    } finally {
        rmSync(relayDir, { recursive: true, force: true });
        await harness.close();
    }
});
