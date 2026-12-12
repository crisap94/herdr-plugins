import { must, parseNonEmptyText, type Instant, type NonEmptyText, type Text } from '@stateforge-labs/session-ledger';
import type { Exchange } from '../call.ts';

export function logAccess(exchange: Exchange, path: Text, now: () => Instant, log: (line: NonEmptyText) => void): void {
    const began = now();
    const { request, response, requestId, listener } = exchange;
    response.once('close', () => {
        log(must(parseNonEmptyText(`api: ${request.method} ${path} ${response.statusCode} ${now() - began}ms ${requestId} ${listener}`)));
    });
}
