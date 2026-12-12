import type { IncomingMessage, ServerResponse } from 'node:http';
import { must, parseNonEmptyText, parseText, type Instant, type NonEmptyText, type Text } from '@stateforge-labs/session-ledger';
import { NO, YES } from '#src/recap/domain/gui-tab-parts.ts';
import type { Pid } from '#src/recap/domain/pid.ts';
import { type OperationId, type RouteMatch } from '#src/wire/api/index.ts';
import type { ApiCall, ApiContext, Exchange, ListenerKind } from './call.ts';
import { dispatch } from './routes.ts';
import { groupsFor } from './routes/index.ts';
import { sendFailure, type ApiFailure, type ApiStatus } from './reply.ts';
import type { GroupRoutes, RouteHandler, RouteRequest } from './routes/types.ts';
import { logAccess } from './middleware/access-log.ts';
import { jsonCheck, readBody } from './middleware/body.ts';
import { fail, reportInternal, send } from './middleware/errors.ts';
import { guard, type Credentials } from './middleware/guard.ts';
import { keyOf, withKey } from './middleware/idempotency.ts';
import { isLegacy, pathnameOf, targetOf } from './middleware/path.ts';
import { REQUEST_ID_HEADER, requestIdOf } from './middleware/request-id.ts';

export interface RouterSetup {
    readonly context: ApiContext;
    readonly log: (line: NonEmptyText) => void;
    readonly self: Pid;
    readonly credentials: Credentials;
    readonly startedAt: () => Instant;
}

export type Router = (request: IncomingMessage, response: ServerResponse, listener: ListenerKind) => Promise<void>;

export const groupsServed = (context: ApiContext, self: Pid): readonly GroupRoutes[] => {
    const only = context.groups;
    return groupsFor(self).filter((each) => only === undefined || only.includes(each.group));
};

const handlerFor = (groups: readonly GroupRoutes[], id: OperationId): RouteHandler | undefined => groups.map((each) => each.handlers[id]).find((each) => each !== undefined);

function refuseLegacy(exchange: Exchange, word: ApiFailure, status: ApiStatus): void {
    sendFailure(exchange.response, status, word);
}

async function serveLegacy(setup: RouterSetup, exchange: Exchange, url: URL): Promise<void> {
    const read = await readBody(exchange.request);
    if (read.kind === 'too-large') { return refuseLegacy(exchange, 'payload-too-large', 413); }
    const call: ApiCall = { request: exchange.request, response: exchange.response, url, gone: exchange.gone, body: read.body, startedAt: setup.startedAt() };
    await dispatch(call, setup.context, setup.self);
}

async function serveApi(setup: RouterSetup, exchange: Exchange, url: URL, match: RouteMatch): Promise<void> {
    if (match.kind === 'not-found') { return send(exchange, fail('not-found')); }
    if (match.kind === 'method-not-allowed') {
        exchange.response.setHeader('Allow', match.allowed.join(', '));
        return send(exchange, fail('method-not-allowed'));
    }
    const handler = handlerFor(groupsServed(setup.context, setup.self), match.route.id);
    if (handler === undefined) { return send(exchange, fail('not-found')); }
    const read = await readBody(exchange.request);
    if (read.kind === 'too-large') { return send(exchange, fail('payload-too-large')); }
    const checked = jsonCheck(exchange.request, read.body);
    if (checked.kind === 'refused') { return send(exchange, checked.answer); }
    const request: RouteRequest = {
        params: new Map(Object.entries(match.params).map(([name, value]): [NonEmptyText, Text] => [must(parseNonEmptyText(name)), must(parseText(value))])), query: url.searchParams, body: read.body, requestId: exchange.requestId,
        listener: exchange.listener, idempotencyKey: keyOf(exchange.request), gone: exchange.gone,
    };
    send(exchange, await withKey(request, (given) => handler(given, setup.context)));
}

async function chain(setup: RouterSetup, exchange: Exchange): Promise<void> {
    const { request } = exchange;
    const pathname = pathnameOf(request);
    const legacy = isLegacy(pathname);
    const verdict = guard(exchange, pathname, setup.credentials);
    if (verdict.kind === 'refuse') {
        if (legacy === YES) { return sendFailure(exchange.response, verdict.word === 'bad-host' ? 403 : 401, verdict.word); }
        return send(exchange, fail(verdict.word));
    }
    const target = targetOf(must(parseText(request.method ?? '')), pathname);
    const base = `http://127.0.0.1:${setup.credentials.port()}`;
    if (!URL.canParse(request.url ?? '/', base)) { return legacy === YES ? refuseLegacy(exchange, 'bad-request', 400) : send(exchange, fail('bad-request')); }
    const url = new URL(request.url ?? '/', base);
    if (target.kind === 'legacy') { return serveLegacy(setup, exchange, url); }
    await serveApi(setup, exchange, url, target.match);
}

function failed(exchange: Exchange, why: Text, log: (line: NonEmptyText) => void): void {
    if (isLegacy(pathnameOf(exchange.request)) === NO) { return reportInternal(exchange, why, log); }
    log(must(parseNonEmptyText(`api: ${exchange.requestId} failed: ${why}`)));
    sendFailure(exchange.response, 500, 'internal');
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
