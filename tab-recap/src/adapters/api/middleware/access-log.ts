import { must, parseCount, parseNonEmptyText, parseText, type Count, type Instant, type NonEmptyText, type Text } from '@stateforge-labs/session-ledger';
import { NO, YES, type Flag } from '#src/recap/domain/gui-tab-parts.ts';
import type { DaemonEvents } from '#src/ports/daemon-events.ts';
import type { Exchange } from '../call.ts';
import { isOpenPath } from './path.ts';

const EVENT_PATHS: ReadonlySet<string> = new Set(['/api/v1/events', '/api/v1/events/', '/v1/events']);
const DIGITS = /^\d{1,15}$/u;

function sinceOf(exchange: Exchange): Count | null {
    const raw = new URL(exchange.request.url ?? '/', 'http://localhost').searchParams.get('since') ?? '0';
    return DIGITS.test(raw) ? must(parseCount(Number(raw))) : null;
}

function quiet(exchange: Exchange, path: Text, bus: DaemonEvents): Flag {
    const { request, response } = exchange;
    if (response.statusCode !== 200) { return NO; }
    if (isOpenPath(must(parseText(request.method ?? 'GET')), path) === YES) { return YES; }
    return EVENT_PATHS.has(path) && sinceOf(exchange) === bus.current() ? YES : NO;
}

export function logAccess(exchange: Exchange, path: Text, now: () => Instant, log: (line: NonEmptyText) => void, bus: DaemonEvents): void {
    const began = now();
    const { request, response, requestId, listener } = exchange;
    response.once('close', () => {
        if (quiet(exchange, path, bus) === YES) { return; }
        log(must(parseNonEmptyText(`api: ${request.method} ${path} ${response.statusCode} ${now() - began}ms ${requestId} ${listener}`)));
    });
}
