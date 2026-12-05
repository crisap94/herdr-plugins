import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AGENT_ENV, type AgentRequest, type AgentResponse } from '#src/wire/agent/contract.ts';
import { ROUTE, relayWorld, type Posted } from './relay-world.ts';

const DEFINITIONS = [{ name: 'recap_open', description: 'Open the facts', inputSchema: { type: 'object', properties: {} } }];
const ENV = { [AGENT_ENV.pane]: 'p_7', [AGENT_ENV.session]: 'sess-1' };
const CAPABILITIES = { tools: {}, resources: {}, extensions: { 'io.modelcontextprotocol/skills': {} } };
const CLAIM = { harness: 'claude', pane: 'p_7', session: 'sess-1' };

function scripted(posted: Posted): AgentResponse {
    const request = posted.body as AgentRequest;
    if (request.kind === 'list') return { kind: 'tools', tools: DEFINITIONS };
    if (request.kind === 'rpc') return { kind: 'rpc', ok: false, code: -32601, message: 'Method not found' };
    return { kind: 'result', text: `ran ${request.tool}`, isError: false };
}

test('initialize echoes the client protocol version and names tab-recap; ping answers empty; no daemon call is made', async () => {
    const world = await relayWorld(scripted);
    try {
        const replies = await world.talk([
            { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'x', version: '1' } } },
            { jsonrpc: '2.0', id: 2, method: 'ping' },
        ]);
        assert.deepEqual(replies, [
            { jsonrpc: '2.0', id: 1, result: { protocolVersion: '2024-11-05', capabilities: CAPABILITIES, serverInfo: { name: 'tab-recap', version: '1' } } },
            { jsonrpc: '2.0', id: 2, result: {} },
        ]);
        assert.equal(world.posted.length, 0);
    } finally {
        await world.close();
    }
});

test('notifications get no reply, even when the method is unknown', async () => {
    const world = await relayWorld(scripted);
    try {
        const replies = await world.talk([
            { jsonrpc: '2.0', method: 'notifications/initialized' },
            { jsonrpc: '2.0', method: 'something/else', params: {} },
            { jsonrpc: '2.0', id: 3, method: 'ping' },
        ]);
        assert.deepEqual(replies, [{ jsonrpc: '2.0', id: 3, result: {} }]);
    } finally {
        await world.close();
    }
});

test('tools/list posts a list request with the caller from the environment and returns the daemon tools', async () => {
    const world = await relayWorld(scripted);
    try {
        const replies = await world.talk([{ jsonrpc: '2.0', id: 4, method: 'tools/list' }], ENV);
        assert.deepEqual(replies, [{ jsonrpc: '2.0', id: 4, result: { tools: DEFINITIONS } }]);
        assert.deepEqual(world.posted, [{ path: ROUTE, method: 'POST', body: { kind: 'list', caller: CLAIM } }]);
    } finally {
        await world.close();
    }
});

test('tools/call posts the tool and arguments and maps the daemon answer to an MCP result', async () => {
    const world = await relayWorld((posted) => ((posted.body as AgentRequest).kind === 'call' ? { kind: 'result', text: 'no such fact', isError: true } : { kind: 'tools', tools: [] }));
    try {
        const replies = await world.talk([{ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'recap_open', arguments: { fact: '#a1b2c3' } } }], ENV);
        assert.deepEqual(replies, [{ jsonrpc: '2.0', id: 5, result: { content: [{ type: 'text', text: 'no such fact' }], isError: true } }]);
        assert.deepEqual(world.posted.map((entry) => entry.body), [{ kind: 'call', caller: CLAIM, tool: 'recap_open', args: { fact: '#a1b2c3' } }]);
    } finally {
        await world.close();
    }
});

test('without the herdr pane or session variables the claim carries nulls; arguments default to an empty object', async () => {
    const world = await relayWorld(scripted);
    try {
        const replies = await world.talk([{ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'recap_search' } }], { [AGENT_ENV.session]: '' });
        assert.deepEqual(replies, [{ jsonrpc: '2.0', id: 6, result: { content: [{ type: 'text', text: 'ran recap_search' }], isError: false } }]);
        assert.deepEqual(world.posted.map((entry) => entry.body), [{ kind: 'call', caller: { harness: 'claude', pane: null, session: null }, tool: 'recap_search', args: {} }]);
    } finally {
        await world.close();
    }
});

test('a dead socket turns tools/call into a tool error text and tools/list into a JSON-RPC error, and the relay stays alive', async () => {
    const world = await relayWorld('down');
    try {
        const replies = await world.talk([
            { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'recap_open', arguments: {} } },
            { jsonrpc: '2.0', id: 8, method: 'tools/list' },
            { jsonrpc: '2.0', id: 9, method: 'ping' },
        ]);
        const byId = new Map(replies.map((reply) => [reply['id'], reply]));
        assert.deepEqual(byId.get(7), { jsonrpc: '2.0', id: 7, result: { content: [{ type: 'text', text: 'tab-recap is not reachable: the recap tools are off or the daemon is not running.' }], isError: true } });
        const listError = byId.get(8)?.['error'] as { code: number };
        assert.equal(listError.code, -32603);
        assert.deepEqual(byId.get(9), { jsonrpc: '2.0', id: 9, result: {} });
    } finally {
        await world.close();
    }
});

test('a bad reply (not JSON, a 500, an unknown kind) is a tool error text, never a crash', async () => {
    for (const daemon of ['html', 'status-500', (): { kind: string } => ({ kind: 'surprise' })] as const) {
        const world = await relayWorld(daemon);
        try {
            const [reply] = await world.talk([{ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'recap_open', arguments: {} } }]);
            const result = reply?.['result'] as { content: { text: string }[]; isError: boolean };
            assert.equal(result.isError, true);
            assert.ok(result.content[0]?.text.startsWith('tab-recap '));
        } finally {
            await world.close();
        }
    }
});

test('a daemon that never answers ends in a tool error when the relay timeout runs out', async () => {
    const world = await relayWorld('hang', { timeoutMs: 80 });
    try {
        const [reply] = await world.talk([{ jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'recap_open', arguments: {} } }]);
        const result = reply?.['result'] as { isError: boolean };
        assert.equal(result.isError, true);
    } finally {
        await world.close();
    }
});

test('an unknown method goes to the daemon and its -32601 comes back; a line that is not JSON answers -32700; a call without a tool name or without params answers -32602', async () => {
    const world = await relayWorld(scripted);
    try {
        const replies = await world.talk([
            { jsonrpc: '2.0', id: 12, method: 'completion/complete' },
            'this is not json',
            { jsonrpc: '2.0', id: 13, method: 'tools/call', params: {} },
            { jsonrpc: '2.0', id: 14, method: 'tools/call' },
        ]);
        const codes = new Map(replies.map((reply) => [reply['id'], (reply['error'] as { code: number }).code]));
        assert.deepEqual(codes, new Map([[12, -32601], [null, -32700], [13, -32602], [14, -32602]]));
        assert.deepEqual(world.posted.map((entry) => (entry.body as AgentRequest).kind), ['rpc']);
    } finally {
        await world.close();
    }
});

test('a request split across byte chunks, and a last line without a newline, are both answered', async () => {
    const world = await relayWorld(scripted);
    try {
        const first = new TextEncoder().encode('{"jsonrpc":"2.0","id":14,"met');
        const second = new TextEncoder().encode('hod":"ping"}\n{"jsonrpc":"2.0","id":15,"method":"ping"}');
        const replies = await world.talkRaw([first, second]);
        assert.deepEqual(replies, [{ jsonrpc: '2.0', id: 14, result: {} }, { jsonrpc: '2.0', id: 15, result: {} }]);
    } finally {
        await world.close();
    }
});

const META = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientInfo': { name: 'x', version: '1' }, 'io.modelcontextprotocol/clientCapabilities': {} };

test('server/discover answers locally with the versions, the skills capability, the server info and a ttl, and ignores params._meta', async () => {
    const world = await relayWorld(scripted);
    try {
        const replies = await world.talk([{ jsonrpc: '2.0', id: 1, method: 'server/discover', params: { '_meta': META } }, { jsonrpc: '2.0', id: 2, method: 'server/discover' }]);
        const result = replies[0]?.['result'] as { supportedVersions: string[]; capabilities: unknown; _meta: Record<string, unknown>; resultType: string; ttlMs: number; cacheScope: string };
        assert.equal(result.supportedVersions[0], '2026-07-28');
        assert.ok(result.supportedVersions.includes('2025-06-18'));
        assert.deepEqual(result.capabilities, CAPABILITIES);
        assert.deepEqual(result['_meta'], { 'io.modelcontextprotocol/serverInfo': { name: 'tab-recap', version: '1' } });
        assert.equal(result.resultType, 'complete');
        assert.equal(result.ttlMs, 300_000);
        assert.equal(result.cacheScope, 'public');
        assert.deepEqual(replies[1]?.['result'], result);
        assert.equal(world.posted.length, 0);
    } finally {
        await world.close();
    }
});

test('a request of the 2026-07-28 revision carries params._meta: tools/list and tools/call answer as before, marked complete', async () => {
    const world = await relayWorld(scripted);
    try {
        const replies = await world.talk([
            { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { '_meta': META } },
            { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { '_meta': META, name: 'recap_open', arguments: {} } },
        ], ENV);
        assert.deepEqual(replies[0], { jsonrpc: '2.0', id: 1, result: { resultType: 'complete', tools: DEFINITIONS } });
        assert.deepEqual(replies[1], { jsonrpc: '2.0', id: 2, result: { resultType: 'complete', content: [{ type: 'text', text: 'ran recap_open' }], isError: false } });
    } finally {
        await world.close();
    }
});

test('skills/list, skills/get, resources/read and resources/list are forwarded as rpc requests with the caller and the params, and the result comes back untouched', async () => {
    const world = await relayWorld((posted) => ({ kind: 'rpc', ok: true, result: { echoed: (posted.body as { method: string }).method } }));
    try {
        const replies = await world.talk([
            { jsonrpc: '2.0', id: 1, method: 'skills/list', params: { '_meta': META } },
            { jsonrpc: '2.0', id: 2, method: 'skills/get', params: { uri: 'skill://checkpoint/SKILL.md' } },
            { jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri: 'skill://checkpoint/SKILL.md' } },
            { jsonrpc: '2.0', id: 4, method: 'resources/list' },
        ], ENV);
        const byId = new Map(replies.map((reply) => [reply['id'], reply['result']]));
        assert.deepEqual(byId.get(1), { echoed: 'skills/list' });
        assert.deepEqual(byId.get(2), { echoed: 'skills/get' });
        assert.deepEqual(byId.get(3), { echoed: 'resources/read' });
        assert.deepEqual(byId.get(4), { echoed: 'resources/list' });
        const bodies = world.posted.map((entry) => entry.body);
        assert.deepEqual(bodies.find((body) => (body as { method: string }).method === 'skills/get'), { kind: 'rpc', caller: CLAIM, method: 'skills/get', params: { uri: 'skill://checkpoint/SKILL.md' } });
        assert.deepEqual(bodies.find((body) => (body as { method: string }).method === 'resources/list'), { kind: 'rpc', caller: CLAIM, method: 'resources/list', params: {} });
    } finally {
        await world.close();
    }
});

test('a daemon error of an rpc request keeps its JSON-RPC code and message', async () => {
    const world = await relayWorld(() => ({ kind: 'rpc', ok: false, code: -32602, message: 'No skill is served at skill://x/SKILL.md' }));
    try {
        const [reply] = await world.talk([{ jsonrpc: '2.0', id: 1, method: 'skills/get', params: { uri: 'skill://x/SKILL.md' } }], ENV);
        assert.deepEqual(reply, { jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'No skill is served at skill://x/SKILL.md' } });
    } finally {
        await world.close();
    }
});

test('with no daemon, an rpc request answers -32603 with the not reachable text; a reply of another kind or an unknown shape answers -32603 too', async () => {
    const down = await relayWorld('down');
    try {
        const [reply] = await down.talk([{ jsonrpc: '2.0', id: 1, method: 'skills/list' }]);
        assert.deepEqual(reply, { jsonrpc: '2.0', id: 1, error: { code: -32603, message: 'tab-recap is not reachable: the recap tools are off or the daemon is not running.' } });
    } finally {
        await down.close();
    }
    for (const daemon of ['html', 'status-500', (): object => ({ kind: 'result', text: 'x', isError: true }), (): object => ({ kind: 'rpc', ok: true, result: 'text' }), (): object => ({ kind: 'rpc', ok: false })] as const) {
        const world = await relayWorld(daemon);
        try {
            const [reply] = await world.talk([{ jsonrpc: '2.0', id: 2, method: 'skills/list' }]);
            assert.equal((reply?.['error'] as { code: number } | undefined)?.code, -32603);
        } finally {
            await world.close();
        }
    }
});

test('a request with id 0 is answered and is not taken for a notification; the Claude Code 2.1.337 sequence needs no initialize', async () => {
    const world = await relayWorld((posted) => ((posted.body as { method?: string }).method === undefined ? { kind: 'tools', tools: DEFINITIONS } : { kind: 'rpc', ok: true, result: { resultType: 'complete', resources: [], ttlMs: 1, cacheScope: 'public' } }));
    try {
        const replies = await world.talk([
            { jsonrpc: '2.0', id: 'server-discover-probe-1', method: 'server/discover', params: { '_meta': META } },
            { jsonrpc: '2.0', id: 0, method: 'skills/list', params: { '_meta': META } },
            { jsonrpc: '2.0', id: 1, method: 'resources/list', params: { '_meta': META } },
            { jsonrpc: '2.0', id: 2, method: 'tools/list', params: { '_meta': META } },
        ], ENV);
        assert.deepEqual(replies.map((reply) => String(reply['id'])).toSorted(), ['0', '1', '2', 'server-discover-probe-1']);
        assert.ok(replies.every((reply) => reply['error'] === undefined));
        assert.deepEqual(world.posted.map((entry) => (entry.body as { method?: string }).method ?? 'tools').toSorted(), ['resources/list', 'skills/list', 'tools']);
    } finally {
        await world.close();
    }
});
