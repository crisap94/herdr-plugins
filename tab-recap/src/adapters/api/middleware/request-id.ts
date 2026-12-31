import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { must, parseNonEmptyText, type NonEmptyText } from '@stateforge-labs/session-ledger';

export const REQUEST_ID_HEADER = 'X-Request-Id';

const ACCEPTABLE = /^[\x21-\x7e]{1,128}$/u;

export function requestIdOf(request: IncomingMessage): NonEmptyText {
    const given = request.headers['x-request-id'];
    return must(parseNonEmptyText(typeof given === 'string' && ACCEPTABLE.test(given) ? given : randomUUID()));
}
