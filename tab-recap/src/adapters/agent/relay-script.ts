import { must, parseText, type Text } from '@stateforge-labs/session-ledger';
import type { FsPath } from '#src/recap/domain/fs-path.ts';
import { AGENT_ENV, AGENT_LIMITS, AGENT_MCP_PATH, AGENT_SKILLS } from '#src/wire/agent/contract.ts';

export const RELAY_SERVER_NAME = 'tab-recap';

export const AGENT_HARNESSES = ['claude', 'opencode', 'antigravity'] as const;

export type AgentHarness = (typeof AGENT_HARNESSES)[number];

export const AGENT_SESSION_ENV: Readonly<Record<AgentHarness, string | null>> = {
    claude: AGENT_ENV.session,
    opencode: null,
    antigravity: null,
};

const RELAY_PROTOCOLS = ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

const TRANSPORT = String.raw`
const FALLBACK_PROTOCOL = '2025-06-18';
const DAEMON_DOWN = 'tab-recap is not reachable: the recap tools are off or the daemon is not running.';
const BAD_REPLY = 'tab-recap answered with something this relay does not understand.';

async function post(options, body) {
    const send = options.fetch ?? fetch;
    try {
        const reply = await send('http://localhost' + CONFIG.path, {
            unix: options.socketPath,
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(CONFIG.timeoutMs),
        });
        return reply.ok ? await reply.json() : null;
    } catch {
        return null;
    }
}

function claimOf(env) {
    const pane = env[CONFIG.env.pane];
    const session = CONFIG.env.session === null ? undefined : env[CONFIG.env.session];
    return {
        harness: CONFIG.harness,
        pane: typeof pane === 'string' && pane !== '' ? pane : null,
        session: typeof session === 'string' && session !== '' ? session : null,
    };
}
`;

const METHODS = String.raw`
const failure = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
const success = (id, result) => ({ jsonrpc: '2.0', id, result });
const toolText = (text, isError) => ({ content: [{ type: 'text', text }], isError });
const isFields = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const newRevision = (params) => isFields(params) && isFields(params._meta) && typeof params._meta[CONFIG.metaVersion] === 'string';
const complete = (params, result) => (newRevision(params) ? { resultType: 'complete', ...result } : result);

async function listTools(id, params, options) {
    const reply = await post(options, { kind: 'list', caller: claimOf(options.env) });
    if (reply === null) return failure(id, -32603, DAEMON_DOWN);
    if (reply.kind !== 'tools' || !Array.isArray(reply.tools)) return failure(id, -32603, BAD_REPLY);
    return success(id, complete(params, { tools: reply.tools }));
}

async function callTool(id, params, options) {
    const tool = isFields(params) ? params.name : undefined;
    if (typeof tool !== 'string') return failure(id, -32602, 'tools/call needs a tool name');
    const given = params.arguments;
    const args = isFields(given) ? given : {};
    const reply = await post(options, { kind: 'call', caller: claimOf(options.env), tool, args });
    if (reply === null) return success(id, complete(params, toolText(DAEMON_DOWN, true)));
    if (reply.kind !== 'result' || typeof reply.text !== 'string') return success(id, complete(params, toolText(BAD_REPLY, true)));
    return success(id, complete(params, toolText(reply.text, reply.isError === true)));
}

async function forward(id, method, params, options) {
    const sent = isFields(params) ? params : {};
    const reply = await post(options, { kind: 'rpc', caller: claimOf(options.env), method, params: sent });
    if (reply === null) return failure(id, -32603, DAEMON_DOWN);
    if (reply.kind !== 'rpc') return failure(id, -32603, BAD_REPLY);
    if (reply.ok === true && isFields(reply.result)) return success(id, reply.result);
    if (reply.ok === false && Number.isInteger(reply.code) && typeof reply.message === 'string') return failure(id, reply.code, reply.message);
    return failure(id, -32603, BAD_REPLY);
}

function protocolOf(params) {
    const asked = isFields(params) ? params.protocolVersion : undefined;
    return typeof asked === 'string' && asked !== '' ? asked : FALLBACK_PROTOCOL;
}

const serverInfo = () => ({ name: CONFIG.name, version: '1' });

const discover = (id) => success(id, {
    resultType: 'complete',
    supportedVersions: CONFIG.versions,
    capabilities: CONFIG.capabilities,
    _meta: { [CONFIG.metaServerInfo]: serverInfo() },
    ttlMs: CONFIG.ttlMs,
    cacheScope: 'public',
});

export async function answer(message, options) {
    if (!isFields(message)) return failure(null, -32600, 'Invalid Request');
    const id = message.id;
    if (id === undefined || id === null) return null;
    if (typeof message.method !== 'string') return failure(id, -32600, 'Invalid Request');
    if (message.method === 'initialize') {
        return success(id, { protocolVersion: protocolOf(message.params), capabilities: CONFIG.capabilities, serverInfo: serverInfo() });
    }
    if (message.method === 'server/discover') return discover(id);
    if (message.method === 'ping') return success(id, {});
    if (message.method === 'tools/list') return listTools(id, message.params, options);
    if (message.method === 'tools/call') return callTool(id, message.params, options);
    return forward(id, message.method, message.params, options);
}
`;

const LOOP = String.raw`
export async function runRelay(options) {
    const pending = new Set();
    const decoder = new TextDecoder();
    const send = (reply) => {
        if (reply !== null) options.write(JSON.stringify(reply) + '\n');
    };
    const handle = (line) => {
        if (line.trim() === '') return;
        let message;
        try {
            message = JSON.parse(line);
        } catch {
            return send(failure(null, -32700, 'Parse error'));
        }
        const work = answer(message, options).then(send, () => send(failure(message?.id ?? null, -32603, 'Internal error')));
        pending.add(work);
        work.finally(() => pending.delete(work));
    };
    let buffer = '';
    for await (const chunk of options.stdin) {
        buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
        let end = buffer.indexOf('\n');
        while (end >= 0) {
            handle(buffer.slice(0, end));
            buffer = buffer.slice(end + 1);
            end = buffer.indexOf('\n');
        }
    }
    handle(buffer + decoder.decode());
    await Promise.all([...pending]);
}

if (import.meta.main) {
    await runRelay({ stdin: Bun.stdin.stream(), write: (text) => { process.stdout.write(text); }, env: process.env, socketPath: CONFIG.socketPath });
}
`;

export function renderRelayScript(socketPath: FsPath, harness: AgentHarness = 'claude'): Text {
    const config = {
        socketPath,
        path: AGENT_MCP_PATH,
        timeoutMs: AGENT_LIMITS.relayTimeoutMs,
        env: { pane: AGENT_ENV.pane, session: AGENT_SESSION_ENV[harness] },
        harness,
        name: RELAY_SERVER_NAME,
        capabilities: { tools: {}, resources: {}, extensions: { [AGENT_SKILLS.extension]: {} } },
        versions: RELAY_PROTOCOLS,
        metaVersion: 'io.modelcontextprotocol/protocolVersion',
        metaServerInfo: 'io.modelcontextprotocol/serverInfo',
        ttlMs: AGENT_SKILLS.servedTtlMs,
    };
    return must(parseText([`const CONFIG = ${JSON.stringify(config)};`, TRANSPORT, METHODS, LOOP].join('')));
}
