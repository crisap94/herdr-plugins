import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { request, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { instant, must, parseCount, parseDirectory, parseNonEmptyText, textOf, type Count } from '@stateforge-labs/session-ledger';
import { DaemonBus } from '#src/adapters/api/bus.ts';
import { createRouter } from '#src/adapters/api/router.ts';
import { OpenLeases } from '#src/adapters/desktop/lease.ts';
import type { AgentRoute } from '#src/ports/agent-tools.ts';
import type { HookReceiver } from '#src/wire/hooks/contract.ts';
import { HOOK_LIMITS } from '#src/wire/hooks/contract.ts';
import { IDLE_TIMEOUT_SECONDS } from '#src/wire/api/index.ts';
import { startHookEndpoint, type PreCompactReceiver } from '#src/adapters/hooks/endpoint.ts';
import { parseFsPath } from '#src/recap/domain/fs-path.ts';
import { AGENT_LIMITS, AGENT_MCP_PATH, AGENT_TOOL_NAMES, type AgentResponse } from '#src/wire/agent/contract.ts';
import { apiWorld } from '#test/support/api-world.ts';
import { PANE_A, PANE_B, SESSION_A, SESSION_B, closedFact, claim, factIn, worldOf, type World } from './agent-world.ts';

interface Reply {
    readonly status: number;
    readonly body: string;
}

function post(socketPath: string, path: string, body: string): Promise<Reply> {
    return new Promise((resolve, reject) => {
        const req = request({ socketPath, method: 'POST', path, headers: { host: 'localhost', 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('end', () => { resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }); });
            res.on('error', reject);
        });
        req.on('error', reject);
        req.end(body);
    });
}

const RECEIVER: HookReceiver & PreCompactReceiver = { handle: () => ({ kind: 'nothing' }), preCompact: () => ({ kind: 'nothing' }) };

async function overRoute(route: AgentRoute | null, run: (send: (body: unknown, path?: string) => Promise<Reply>) => Promise<void>): Promise<void> {
    const world = await apiWorld({ context: { agentTools: route } });
    try {
        await run(async (body, path = AGENT_MCP_PATH): Promise<Reply> => {
            const raw = typeof body === 'string' ? body : JSON.stringify(body);
            const reply = await world.call('socket', 'POST', path, { body: raw, headers: { 'content-type': 'application/json' } });
            return { status: reply.status, body: reply.text };
        });
    } finally {
        await world.close();
    }
}

const callOf = (pane: string | null, session: string | null, tool: string, args: Record<string, unknown> = {}): unknown => ({ kind: 'call', caller: claim(pane, session), tool, args });

const answerOf = async (send: (body: unknown) => Promise<Reply>, pane: string | null, session: string | null, tool: string, args: Record<string, unknown> = {}): Promise<Extract<AgentResponse, { kind: 'result' }>> => {
    const reply = await send(callOf(pane, session, tool, args));
    const parsed: AgentResponse = JSON.parse(reply.body);
    assert.equal(reply.status, 200);
    assert.ok(parsed.kind === 'result', reply.body);
    return parsed;
};

const FACTS = [
    factIn(SESSION_A, 'fa1', 'goal', 'Ship the cart rewrite'),
    factIn(SESSION_A, 'fa2', 'decisions', 'Store carts in SQLite', { why: textOf('the shop already ships SQLite') }),
    factIn(SESSION_A, 'fa3', 'needs', 'Confirm the price API key'),
    closedFact(SESSION_A, 'fa4', 'Wait for the staging deploy', 'done'),
    factIn(SESSION_B, 'fb1', 'goal', 'Migrate the billing tables'),
    factIn(SESSION_B, 'fb2', 'needs', 'Ask finance about the rounding rule'),
];

const worldWith = (): World => worldOf({ facts: FACTS });

function propertyNames(schema: unknown): string[] {
    if (typeof schema !== 'object' || schema === null) {
        return [];
    }
    const names: string[] = [];
    for (const [key, value] of Object.entries(schema)) {
        if (key === 'properties' && typeof value === 'object' && value !== null) {
            names.push(...Object.keys(value));
        }
        names.push(...propertyNames(value));
    }
    return names;
}

test('the tool list holds the five tools and none of their schemas has an identity field', async () => {
    await overRoute(worldWith().tools, async (send) => {
        const reply = await send({ kind: 'list', caller: claim(PANE_A, SESSION_A) });
        const listed: AgentResponse = JSON.parse(reply.body);
        assert.ok(listed.kind === 'tools');
        assert.deepEqual(listed.tools.map((tool) => tool.name), [...AGENT_TOOL_NAMES]);
        const names = listed.tools.flatMap((tool) => propertyNames(tool.inputSchema));
        assert.ok(names.length > 5, 'the schemas have fields');
        assert.deepEqual(names.filter((name) => /session|tab|scope|task|pane|caller|harness/iu.test(name)), []);
    });
});

test('an agent reads the open notes of its own conversation, by section, with short ids', async () => {
    await overRoute(worldWith().tools, async (send) => {
        const answer = await answerOf(send, PANE_A, SESSION_A, 'recap_open');
        assert.equal(answer.isError, false);
        assert.match(answer.text, /## Goal\n#[0-9a-f]{6,} Ship the cart rewrite/u);
        assert.match(answer.text, /## Decisions\n#[0-9a-f]{6,} Store carts in SQLite \(why: the shop already ships SQLite\)/u);
        assert.match(answer.text, /## Needs\n#[0-9a-f]{6,} Confirm the price API key/u);
        assert.ok(!answer.text.includes('staging deploy'), 'a closed note is not open');
    });
});

test('an agent cannot see the notes of another agent, in the open list or in a search', async () => {
    await overRoute(worldWith().tools, async (send) => {
        const a = await answerOf(send, PANE_A, SESSION_A, 'recap_open');
        const b = await answerOf(send, PANE_B, SESSION_B, 'recap_open');
        assert.ok(a.text.includes('cart') && !a.text.includes('billing') && !a.text.includes('finance'));
        assert.ok(b.text.includes('billing') && !b.text.includes('cart'));
        const foreign = await answerOf(send, PANE_A, SESSION_A, 'recap_search', { query: 'billing' });
        assert.match(foreign.text, /No note of this conversation matches "billing"/u);
        const own = await answerOf(send, PANE_B, SESSION_B, 'recap_search', { query: 'billing' });
        assert.match(own.text, /Migrate the billing tables/u);
    });
});

test('a search finds open and closed notes with the reason and the close reason', async () => {
    await overRoute(worldWith().tools, async (send) => {
        const decision = await answerOf(send, PANE_A, SESSION_A, 'recap_search', { query: 'sqlite' });
        assert.match(decision.text, /open decisions: Store carts in SQLite \(why: the shop already ships SQLite\)/u);
        const closed = await answerOf(send, PANE_A, SESSION_A, 'recap_search', { query: 'STAGING deploy' });
        assert.match(closed.text, /#[0-9a-f]{6,} closed done 2026-12-04 10:01Z needs: Wait for the staging deploy/u);
        const empty = await answerOf(send, PANE_A, SESSION_A, 'recap_search', { query: '   ' });
        assert.match(empty.text, /Give one or more words/u);
    });
});

test('an answer never passes the byte limit and says what it left out', async () => {
    const many = Array.from({ length: 300 }, (_, at) => factIn(SESSION_A, `fx${at}`, 'done', `Finished step ${at} of the long cart rewrite, with a sentence that makes the line longer than most`));
    await overRoute(worldOf({ facts: many }).tools, async (send) => {
        for (const [tool, args] of [['recap_open', {}], ['recap_search', { query: 'step' }]] as const) {
            const answer = await answerOf(send, PANE_A, SESSION_A, tool, args);
            assert.ok(Buffer.byteLength(answer.text) <= AGENT_LIMITS.answerBytes, `${tool} answered ${Buffer.byteLength(answer.text)} bytes`);
            assert.match(answer.text, /\d+ more left out\./u);
        }
    });
});

test('an unknown short id and the short id of another agent\'s note get the same answer', async () => {
    const world = worldWith();
    await overRoute(world.tools, async (send) => {
        const foreignNote = FACTS.find((fact) => fact.id === 'fb1');
        assert.ok(foreignNote !== undefined);
        const foreign = world.ledger.shortIdOf(world.callerOf(PANE_B, SESSION_B), foreignNote.id);
        const foreignAnswer = await answerOf(send, PANE_A, SESSION_A, 'recap_propose_close', { fact: foreign, why: 'done', argument: 'It is finished.' });
        const unknownAnswer = await answerOf(send, PANE_A, SESSION_A, 'recap_propose_close', { fact: '#0a0b0c', why: 'done', argument: 'It is finished.' });
        assert.equal(foreignAnswer.isError, true);
        assert.deepEqual(foreignAnswer, unknownAnswer);
        assert.deepEqual(world.submitted, [], 'nothing reached the review');
    });
});

test('a proposal of the agent\'s own note reaches the review and its verdict comes back', async () => {
    const world = worldWith();
    await overRoute(world.tools, async (send) => {
        const own = FACTS.find((fact) => fact.id === 'fa3');
        assert.ok(own !== undefined);
        const short = world.ledger.shortIdOf(world.callerOf(PANE_A, SESSION_A), own.id);
        const closed = await answerOf(send, PANE_A, SESSION_A, 'recap_propose_close', { fact: short, why: 'answered', argument: 'I read the key from the vault.' });
        assert.equal(closed.isError, false);
        assert.match(closed.text, /Proposal #p1a2b3 accepted: the work is finished\. tab-recap applied it\./u);
        const added = await answerOf(send, PANE_A, SESSION_A, 'recap_propose_add', { section: 'next', text: 'Write the checkout form', argument: 'The form is the next piece.' });
        assert.equal(added.isError, false);
        assert.deepEqual(world.submitted.map((draft) => draft.kind), ['close', 'add']);
        const listed = await answerOf(send, PANE_A, SESSION_A, 'recap_proposals');
        assert.match(listed.text, /^Your proposals, newest first:\n#p1a2b3 round 1 add to next: [^\n]*\n#p1a2b3 round 1 close /u);
    });
});

test('proposals are refused without a checked session, reads are not', async () => {
    await overRoute(worldWith().tools, async (send) => {
        const read = await answerOf(send, PANE_A, null, 'recap_open');
        assert.equal(read.isError, false);
        const proposal = await answerOf(send, PANE_A, null, 'recap_propose_add', { section: 'next', text: 'Write the checkout form', argument: 'Next piece.' });
        assert.equal(proposal.isError, true);
        assert.match(proposal.text, /cannot check which conversation/u);
    });
});

test('a caller that is no followed lane, a nested session and a bad request each get a plain error', async () => {
    await overRoute(worldWith().tools, async (send) => {
        assert.match((await answerOf(send, null, null, 'recap_open')).text, /sent no session id and no pane id/u);
        assert.match((await answerOf(send, 'w9:p9', 'unknown-session', 'recap_open')).text, /follows no lane that runs this conversation/u);
        assert.match((await answerOf(send, PANE_A, 'nested-session', 'recap_open')).text, /not the conversation that runs in its pane/u);
        assert.match((await answerOf(send, PANE_A, SESSION_A, 'recap_delete')).text, /no tool called recap_delete/u);
        assert.match((await answerOf(send, PANE_A, SESSION_A, 'recap_propose_add', { section: 'goal', text: 'x', argument: 'y' })).text, /needs section/u);
        const broken = JSON.parse((await send('{not json')).body);
        assert.deepEqual([broken.kind, broken.isError], ['result', true]);
        const codex = JSON.parse((await send({ kind: 'call', caller: { harness: 'codex', pane: PANE_A, session: null }, tool: 'recap_open', args: {} })).body);
        assert.equal(codex.isError, true);
    });
});

test('the agent route lives on api.sock only, advertises feature agent when enabled, and is gone from hooks.sock', async () => {
    const off = await apiWorld({ context: { agentTools: null } });
    const on = await apiWorld({ context: { agentTools: worldWith().tools } });
    const dir = mkdtempSync(join(tmpdir(), 'agent-hooks-gone-'));
    const hooksSocket = must(parseFsPath(join(dir, 'hooks.sock')));
    const endpoint = await startHookEndpoint({ socketPath: hooksSocket, receiver: RECEIVER, log: () => undefined });
    assert.ok(endpoint !== null);
    try {
        const offHealth = (await off.call('socket', 'GET', '/api/v1/health/')).json() as { features: string[] };
        assert.equal(offHealth.features.includes('agent'), false);
        assert.equal((await off.call('socket', 'POST', AGENT_MCP_PATH, { body: { kind: 'list', caller: claim(PANE_A, SESSION_A) } })).status, 404);

        const onHealth = (await on.call('socket', 'GET', '/api/v1/health/')).json() as { features: string[] };
        assert.equal(onHealth.features.includes('agent'), true);
        assert.equal((await on.call('tcp', 'POST', AGENT_MCP_PATH, { body: { kind: 'list', caller: claim(PANE_A, SESSION_A) } })).status, 404);

        const oldHooks = await post(hooksSocket, '/agent/mcp', JSON.stringify({ kind: 'list', caller: claim(PANE_A, SESSION_A) }));
        assert.equal(oldHooks.status, 404);
        assert.equal(oldHooks.body.includes('recap_open'), false);
    } finally {
        await endpoint.stop();
        rmSync(dir, { recursive: true, force: true });
        await off.close();
        await on.close();
    }
});

const FIXED_NOW = (): ReturnType<typeof instant> => instant(1);

async function runSyntheticAgent(router: ReturnType<typeof createRouter>, listener: 'tcp' | 'socket', payload: string): Promise<{ status: number; bodyRead: boolean; socketTimeouts: number[]; responseTimeouts: number[] }> {
    const socketTimeouts: number[] = [];
    const responseTimeouts: number[] = [];
    let bodyRead = false;
    let status = 0;
    let sent = false;
    const req = Object.assign(new Readable({ read(): void { bodyRead = true; this.push(payload); this.push(null); } }), {
        method: 'POST',
        url: AGENT_MCP_PATH,
        headers: { host: '127.0.0.1:1234', 'x-auth-token': 'tok' },
        socket: { setTimeout: (ms: number): void => { socketTimeouts.push(ms); } },
    }) as unknown as IncomingMessage;
    const res = {
        statusCode: 0,
        get headersSent(): boolean { return sent; },
        destroyed: false,
        setHeader: (): object => res,
        on: (): object => res,
        once: (): object => res,
        setTimeout: (ms: number): object => { responseTimeouts.push(ms); return res; },
        writeHead: (code: number): object => { status = code; res.statusCode = code; return res; },
        end: (): object => { sent = true; return res; },
    } as unknown as ServerResponse;
    await router(req, res, listener);
    return { status, bodyRead, socketTimeouts, responseTimeouts };
}

test('agent.mcp allows >64 KiB up to 1 MiB on socket, rejects >1 MiB with 413, rejects TCP before reading body, and restores 65s/32s timeouts', async () => {
    const world = await apiWorld({ context: { agentTools: worldWith().tools } });
    try {
        const medium = JSON.stringify(callOf(PANE_A, SESSION_A, 'recap_search', { query: 'x'.repeat(80_000) }));
        assert.ok(Buffer.byteLength(medium) > 65_536 && Buffer.byteLength(medium) < HOOK_LIMITS.bodyBytes);
        const ok = await world.call('socket', 'POST', AGENT_MCP_PATH, { body: medium, headers: { 'content-type': 'application/json' } });
        assert.equal(ok.status, 200);
        const huge = JSON.stringify(callOf(PANE_A, SESSION_A, 'recap_search', { query: 'x'.repeat(HOOK_LIMITS.bodyBytes + 1024) }));
        assert.ok(world.socket !== null);
        const big = await fetch(`http://localhost${AGENT_MCP_PATH}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: huge, unix: world.socket } as RequestInit);
        assert.equal(big.status, 413);
        assert.equal((await world.call('tcp', 'POST', AGENT_MCP_PATH, { body: JSON.stringify({ kind: 'list', caller: claim(PANE_A, SESSION_A) }), headers: { 'content-type': 'application/json' } })).status, 404);
    } finally {
        await world.close();
    }
    const router = createRouter({
        context: { dir: must(parseDirectory(tmpdir())), bus: new DaemonBus(FIXED_NOW), leases: new OpenLeases(FIXED_NOW), now: FIXED_NOW, agentTools: worldWith().tools },
        log: (): void => undefined,
        credentials: { token: must(parseNonEmptyText('tok')), port: (): Count => must(parseCount(1234)) },
    });
    const payload = JSON.stringify({ kind: 'list', caller: claim(PANE_A, SESSION_A) });
    const tcp = await runSyntheticAgent(router, 'tcp', payload);
    assert.deepEqual([tcp.status, tcp.bodyRead, tcp.socketTimeouts, tcp.responseTimeouts], [404, false, [], []]);
    const sock = await runSyntheticAgent(router, 'socket', payload);
    const expected = [AGENT_LIMITS.relayTimeoutMs + 5_000, IDLE_TIMEOUT_SECONDS * 1000];
    assert.deepEqual([sock.status, sock.bodyRead, sock.socketTimeouts, sock.responseTimeouts], [200, true, expected, expected]);
});
