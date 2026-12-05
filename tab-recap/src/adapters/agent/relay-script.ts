import { must, parseText, type Text } from '@stateforge-labs/session-ledger';
import type { FsPath } from '#src/recap/domain/fs-path.ts';
import { AGENT_ENV, AGENT_HARNESSES, AGENT_LIMITS, AGENT_MCP_PATH } from '#src/wire/agent/contract.ts';

export const RELAY_SERVER_NAME = 'tab-recap';

const IMPORTS = String.raw`import { request } from 'node:http';
import { createInterface } from 'node:readline';
`;

const TRANSPORT = String.raw`
const FALLBACK_PROTOCOL = '2025-06-18';
const DAEMON_DOWN = 'tab-recap is not reachable: the recap tools are off or the daemon is not running.';
const BAD_REPLY = 'tab-recap answered with something this relay does not understand.';

function post(socketPath, body) {
    return new Promise((resolve) => {
        const payload = JSON.stringify(body);
        const chunks = [];
        let settled = false;
        const settle = (value) => {
            if (settled) return;
            settled = true;
            resolve(value);
        };
        const req = request({
            socketPath,
            path: CONFIG.path,
            method: 'POST',
            timeout: CONFIG.timeoutMs,
            headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) },
        }, (res) => {
            res.on('data', (chunk) => chunks.push(chunk));
            res.on('error', () => settle(null));
            res.on('end', () => {
                if (res.statusCode !== 200) return settle(null);
                try {
                    settle(JSON.parse(Buffer.concat(chunks).toString('utf8')));
                } catch {
                    settle(null);
                }
            });
        });
        req.on('timeout', () => req.destroy());
        req.on('error', () => settle(null));
        req.end(payload);
    });
}

function claimOf(env) {
    const pane = env[CONFIG.env.pane];
    const session = env[CONFIG.env.session];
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

async function listTools(id, options) {
    const reply = await post(options.socketPath, { kind: 'list', caller: claimOf(options.env) });
    if (reply === null) return failure(id, -32603, DAEMON_DOWN);
    if (reply.kind !== 'tools' || !Array.isArray(reply.tools)) return failure(id, -32603, BAD_REPLY);
    return success(id, { tools: reply.tools });
}

async function callTool(id, params, options) {
    const tool = params !== null && typeof params === 'object' ? params.name : undefined;
    if (typeof tool !== 'string') return failure(id, -32602, 'tools/call needs a tool name');
    const given = params.arguments;
    const args = given !== null && typeof given === 'object' && !Array.isArray(given) ? given : {};
    const reply = await post(options.socketPath, { kind: 'call', caller: claimOf(options.env), tool, args });
    if (reply === null) return success(id, toolText(DAEMON_DOWN, true));
    if (reply.kind !== 'result' || typeof reply.text !== 'string') return success(id, toolText(BAD_REPLY, true));
    return success(id, toolText(reply.text, reply.isError === true));
}

function protocolOf(params) {
    const asked = params !== null && typeof params === 'object' ? params.protocolVersion : undefined;
    return typeof asked === 'string' && asked !== '' ? asked : FALLBACK_PROTOCOL;
}

export async function answer(message, options) {
    if (message === null || typeof message !== 'object' || Array.isArray(message)) return failure(null, -32600, 'Invalid Request');
    const id = message.id;
    if (id === undefined || id === null) return null;
    if (typeof message.method !== 'string') return failure(id, -32600, 'Invalid Request');
    if (message.method === 'initialize') {
        return success(id, { protocolVersion: protocolOf(message.params), capabilities: { tools: {} }, serverInfo: { name: CONFIG.name, version: '1' } });
    }
    if (message.method === 'ping') return success(id, {});
    if (message.method === 'tools/list') return listTools(id, options);
    if (message.method === 'tools/call') return callTool(id, message.params, options);
    return failure(id, -32601, 'Method not found');
}
`;

const LOOP = String.raw`
export function runRelay(options) {
    return new Promise((resolve) => {
        const pending = new Set();
        const send = (reply) => {
            if (reply !== null) options.stdout.write(JSON.stringify(reply) + '\n');
        };
        const lines = createInterface({ input: options.stdin, crlfDelay: Infinity });
        lines.on('line', (line) => {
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
        });
        lines.on('close', () => {
            Promise.all([...pending]).then(() => resolve(undefined));
        });
    });
}

if (import.meta.main) {
    await runRelay({ stdin: process.stdin, stdout: process.stdout, env: process.env, socketPath: CONFIG.socketPath });
}
`;

export function renderRelayScript(socketPath: FsPath): Text {
    const config = {
        socketPath,
        path: AGENT_MCP_PATH,
        timeoutMs: AGENT_LIMITS.relayTimeoutMs,
        env: AGENT_ENV,
        harness: AGENT_HARNESSES[0],
        name: RELAY_SERVER_NAME,
    };
    return must(parseText([IMPORTS, `const CONFIG = ${JSON.stringify(config)};`, TRANSPORT, METHODS, LOOP].join('')));
}
