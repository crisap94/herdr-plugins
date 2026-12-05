import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AGENT_ENV, type AgentRequest, type AgentResponse } from '#src/wire/agent/contract.ts';
import { ROUTE, relayWorld, type Posted } from './relay-world.ts';

const DEFINITIONS = [{ name: 'recap_open', description: 'Open the facts', inputSchema: { type: 'object', properties: {} } }];
const ENV = { [AGENT_ENV.pane]: 'p_7', [AGENT_ENV.session]: 'sess-1' };
const CLAIM = { harness: 'claude', pane: 'p_7', session: 'sess-1', terminal: null };

function scripted(posted: Posted): AgentResponse {
    const request = posted.body as AgentRequest;
    return request.kind === 'list' ? { kind: 'tools', tools: DEFINITIONS } : { kind: 'result', text: `ran ${request.tool}`, isError: false };
}

test('initialize echoes the client protocol version and names tab-recap; ping answers empty; no daemon call is made', async () => {
    const world = await relayWorld(scripted);
    try {
        const replies = await world.talk([
            { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'x', version: '1' } } },
            { jsonrpc: '2.0', id: 2, method: 'ping' },
        ]);
        assert.deepEqual(replies, [
            { jsonrpc: '2.0', id: 1, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'tab-recap', version: '1' } } },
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
        assert.deepEqual(world.posted.map((entry) => entry.body), [{ kind: 'call', caller: { harness: 'claude', pane: null, session: null, terminal: null }, tool: 'recap_search', args: {} }]);
    } finally {
        await world.close();
    }
});

test('under herdr-app the claim also carries the herdr-core terminal id from HC_TERMINAL_ID', async () => {
    const world = await relayWorld(scripted);
    try {
        await world.talk([{ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'recap_open', arguments: {} } }], { [AGENT_ENV.pane]: 'w2F:p1', [AGENT_ENV.session]: 'sess-1', [AGENT_ENV.terminal]: 't3p' });
        assert.deepEqual(world.posted.map((entry) => entry.body), [{ kind: 'call', caller: { harness: 'claude', pane: 'w2F:p1', session: 'sess-1', terminal: 't3p' }, tool: 'recap_open', args: {} }]);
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

test('unknown methods answer -32601; a line that is not JSON answers -32700; a call without a tool name answers -32602', async () => {
    const world = await relayWorld(scripted);
    try {
        const replies = await world.talk([
            { jsonrpc: '2.0', id: 12, method: 'resources/list' },
            'this is not json',
            { jsonrpc: '2.0', id: 13, method: 'tools/call', params: {} },
        ]);
        const codes = new Map(replies.map((reply) => [reply['id'], (reply['error'] as { code: number }).code]));
        assert.deepEqual(codes, new Map([[12, -32601], [null, -32700], [13, -32602]]));
        assert.equal(world.posted.length, 0);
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
