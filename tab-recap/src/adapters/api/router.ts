import type { IncomingMessage, ServerResponse } from 'node:http';
import { must, parseCount, parseNonEmptyText, parseText, type NonEmptyText, type Text } from '@stateforge-labs/session-ledger';
import { BODY_CAP_BYTES, IDLE_TIMEOUT_SECONDS, type OperationId, type RouteMatch } from '#src/wire/api/index.ts';
import { AGENT_LIMITS } from '#src/wire/agent/contract.ts';
import { HOOK_LIMITS } from '#src/wire/hooks/contract.ts';
import type { ApiContext, Exchange, ListenerKind } from './call.ts';
import { ROUTE_GROUPS } from './routes/index.ts';
import type { GroupRoutes, RouteHandler, RouteRequest } from './routes/types.ts';
import { logAccess } from './middleware/access-log.ts';
import { jsonCheck, readBody } from './middleware/body.ts';
import { fail, reportInternal, send } from './middleware/errors.ts';
import { guard, type Credentials } from './middleware/guard.ts';
import { keyOf, withKey } from './middleware/idempotency.ts';
import { pathnameOf, targetOf } from './middleware/path.ts';
import { REQUEST_ID_HEADER, requestIdOf } from './middleware/request-id.ts';

export interface RouterSetup {
    readonly context: ApiContext;
    readonly log: (line: NonEmptyText) => void;
    readonly credentials: Credentials;
}

export type Router = (request: IncomingMessage, response: ServerResponse, listener: ListenerKind) => Promise<void>;

const IDLE_MS = IDLE_TIMEOUT_SECONDS * 1000;
const AGENT_TIMEOUT_MS = AGENT_LIMITS.relayTimeoutMs + 5_000;
const AGENT_BODY_CAP = must(parseCount(HOOK_LIMITS.bodyBytes));
const DEFAULT_BODY_CAP = must(parseCount(BODY_CAP_BYTES));

export const groupsServed = (context: ApiContext): readonly GroupRoutes[] => {
    const only = context.groups;
    const hasAgent = context.agentTools !== undefined && context.agentTools !== null;
    return ROUTE_GROUPS.filter((each) => (only === undefined || only.includes(each.group)) && (each.group !== 'agent' || hasAgent));
};

const handlerFor = (groups: readonly GroupRoutes[], id: OperationId): RouteHandler | undefined => groups.map((each) => each.handlers[id]).find((each) => each !== undefined);

async function withAgentTimeout(exchange: Exchange, work: () => Promise<void>): Promise<void> {
    exchange.request.socket.setTimeout(AGENT_TIMEOUT_MS);
    exchange.response.setTimeout(AGENT_TIMEOUT_MS);
    try {
        await work();
    } finally {
        exchange.request.socket.setTimeout(IDLE_MS);
        exchange.response.setTimeout(IDLE_MS);
    }
}

async function dispatchMatched(setup: RouterSetup, exchange: Exchange, url: URL, match: RouteMatch): Promise<void> {
    if (match.kind !== 'matched') { return; }
    const handler = handlerFor(groupsServed(setup.context), match.route.id);
    if (handler === undefined) { return send(exchange, fail('not-found')); }
    const isAgent = match.route.id === 'agent.mcp';
    if (isAgent && exchange.listener !== 'socket') { return send(exchange, fail('not-found')); }
    const work = async (): Promise<void> => {
        const read = await readBody(exchange.request, isAgent ? AGENT_BODY_CAP : DEFAULT_BODY_CAP);
        if (read.kind === 'too-large') { return send(exchange, fail('payload-too-large')); }
        if (!isAgent) {
            const checked = jsonCheck(exchange.request, read.body);
            if (checked.kind === 'refused') { return send(exchange, checked.answer); }
        }
        const request: RouteRequest = {
            params: new Map(Object.entries(match.params).map(([name, value]): [NonEmptyText, Text] => [must(parseNonEmptyText(name)), must(parseText(value))])), query: url.searchParams, body: read.body, requestId: exchange.requestId,
            listener: exchange.listener, idempotencyKey: keyOf(exchange.request), gone: exchange.gone,
        };
        send(exchange, await withKey(request, (given) => handler(given, setup.context)));
    };
    await (isAgent ? withAgentTimeout(exchange, work) : work());
}

async function serveApi(setup: RouterSetup, exchange: Exchange, url: URL, match: RouteMatch): Promise<void> {
    if (match.kind === 'not-found') { return send(exchange, fail('not-found')); }
    if (match.kind === 'method-not-allowed') {
        exchange.response.setHeader('Allow', match.allowed.join(', '));
        return send(exchange, fail('method-not-allowed'));
    }
    await dispatchMatched(setup, exchange, url, match);
}

async function chain(setup: RouterSetup, exchange: Exchange): Promise<void> {
    const { request } = exchange;
    const pathname = pathnameOf(request);
    const verdict = guard(exchange, pathname, setup.credentials);
    if (verdict.kind === 'refuse') { return send(exchange, fail(verdict.word)); }
    const base = `http://127.0.0.1:${setup.credentials.port()}`;
    if (!URL.canParse(request.url ?? '/', base)) { return send(exchange, fail('bad-request')); }
    await serveApi(setup, exchange, new URL(request.url ?? '/', base), targetOf(must(parseText(request.method ?? '')), pathname));
}

function failed(exchange: Exchange, why: Text, log: (line: NonEmptyText) => void): void {
    reportInternal(exchange, why, log);
}

export function createRouter(setup: RouterSetup): Router {
    return async (request, response, listener): Promise<void> => {
        const requestId = requestIdOf(request);
        response.setHeader(REQUEST_ID_HEADER, requestId);
        response.setHeader('Cache-Control', 'no-store');
        const gone = new AbortController();
        response.on('close', () => { gone.abort(); });
        const exchange: Exchange = { request, response, listener, requestId, gone: gone.signal };
        logAccess(exchange, pathnameOf(request), setup.context.now, setup.log, setup.context.bus);
        try {
            await chain(setup, exchange);
        } catch (error) {
            failed(exchange, must(parseText(error instanceof Error ? error.message : String(error))), setup.log);
        }
    };
}
