import { duration, must, parseCount, parseNonEmptyText, parseText, textOf, type Count, type NonEmptyText } from '@stateforge-labs/session-ledger';
import { YES } from '#src/recap/domain/gui-tab-parts.ts';
import { API_POLL_CAP_S, API_POLL_DEFAULT_S } from '../constants.ts';
import { eventsHandler } from '../events.ts';
import { fail, json } from '../middleware/errors.ts';
import type { GroupRoutes, RouteHandler } from './types.ts';

const SINCE: NonEmptyText = must(parseNonEmptyText('since'));
const WAIT: NonEmptyText = must(parseNonEmptyText('wait'));
const DIGITS = /^\d{1,15}$/u;
const ZERO = must(parseCount(0));

const WHOLE = must(parseText('must be a whole number'));

function digits(query: URLSearchParams, name: NonEmptyText, fallback: Count): Count | null {
    const raw = query.get(name);
    if (raw === null) { return fallback; }
    return DIGITS.test(raw) ? must(parseCount(Number(raw))) : null;
}

const list: RouteHandler = async (request, context) => {
    const since = digits(request.query, SINCE, ZERO);
    const wait = digits(request.query, WAIT, API_POLL_DEFAULT_S);
    if (since === null || wait === null) {
        return fail('validation', null, new Map([...(since === null ? [[SINCE, [WHOLE]] as const] : []), ...(wait === null ? [[WAIT, [WHOLE]] as const] : [])]));
    }
    const read = await context.bus.wait(since, duration(Math.min(wait, API_POLL_CAP_S) * 1000), request.gone);
    return json(200, textOf(JSON.stringify({
        results: read.events.map((event) => ({ seq: event.seq, topic: event.topic, tab: event.tab, at: event.at })),
        seq: read.seq,
        epoch: context.identity?.startedAt() ?? 0,
        isReset: read.reset === YES,
    })));
};

export const eventsRoutes: GroupRoutes = {
    group: 'events',
    handlers: { 'events.list': list },
    legacy: [{ pattern: /^\/v1\/events$/u, handlers: { GET: eventsHandler } }],
};
