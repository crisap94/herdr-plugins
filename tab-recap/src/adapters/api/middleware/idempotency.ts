import { must, parseNonEmptyText, type NonEmptyText } from '@stateforge-labs/session-ledger';
import type { IncomingMessage } from 'node:http';
import type { RouteAnswer, RouteRequest } from '../routes/types.ts';

export function keyOf(request: IncomingMessage): NonEmptyText | null {
    const given = request.headers['idempotency-key'];
    return typeof given === 'string' && given !== '' ? must(parseNonEmptyText(given)) : null;
}

export function withKey(request: RouteRequest, next: (request: RouteRequest) => Promise<RouteAnswer>): Promise<RouteAnswer> {
    return next(request);
}
