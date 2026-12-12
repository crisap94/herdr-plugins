import { must, parseNonEmptyText, parseText, type NonEmptyText, type Text } from '@stateforge-labs/session-ledger';
import { NO, YES, type Flag } from '#src/recap/domain/gui-tab-parts.ts';
import type { ErrorWord, HttpStatus } from '#src/wire/api/index.ts';
import type { Exchange } from '../call.ts';
import { errorReply } from '../errors.ts';
import type { ErrorDetail, RouteAnswer } from '../routes/types.ts';

export type SuccessStatus = 200 | 202;

type Status = SuccessStatus | HttpStatus;

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };

export const fail = (word: ErrorWord, message: Text | null = null, detail: ErrorDetail | null = null): RouteAnswer => ({ kind: 'error', word, message, detail });

export const json = (status: SuccessStatus, body: Text): RouteAnswer => ({ kind: 'json', status, body });

function write(exchange: Exchange, status: Status, body: Text, close: Flag): void {
    const { response } = exchange;
    if (response.headersSent || response.destroyed) { return; }
    response.writeHead(status, { ...JSON_HEADERS, ...(close === YES ? { connection: 'close' } : {}), 'content-length': Buffer.byteLength(body) });
    response.end(body);
}

export function send(exchange: Exchange, answer: RouteAnswer): void {
    if (answer.kind === 'json') { return write(exchange, answer.status, answer.body, NO); }
    if (answer.kind === 'empty') {
        if (!exchange.response.headersSent) { exchange.response.writeHead(204, { 'cache-control': 'no-store' }); }
        exchange.response.end();
        return;
    }
    const reply = errorReply(answer.word, answer.message, answer.detail);
    write(exchange, reply.status, must(parseText(JSON.stringify(reply.body))), reply.status === 413 ? YES : NO);
}

export function reportInternal(exchange: Exchange, why: Text, log: (line: NonEmptyText) => void): void {
    log(must(parseNonEmptyText(`api: ${exchange.requestId} failed: ${why}`)));
    send(exchange, fail('internal'));
}
