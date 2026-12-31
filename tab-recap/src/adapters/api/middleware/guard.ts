import { createHash, timingSafeEqual } from 'node:crypto';
import { must, parseText, type Count, type NonEmptyText, type Text } from '@stateforge-labs/session-ledger';
import { NO, YES, type Flag } from '#src/recap/domain/gui-tab-parts.ts';
import { API_HOST, API_LOCALHOST, API_ROOT } from '../constants.ts';
import type { Exchange } from '../call.ts';
import { isOpenPath } from './path.ts';

export interface Credentials {
    readonly token: NonEmptyText;
    port(): Count;
}

export type Verdict = { readonly kind: 'pass' } | { readonly kind: 'refuse'; readonly word: 'bad-host' | 'unauthorized' };

const PASS: Verdict = { kind: 'pass' };

const same = (given: Text, expected: Text): Flag => (timingSafeEqual(createHash('sha256').update(given).digest(), createHash('sha256').update(expected).digest()) ? YES : NO);

function hostOk(exchange: Exchange, credentials: Credentials): Flag {
    const host = exchange.request.headers.host ?? '';
    const port = credentials.port();
    return host === `${API_HOST}:${port}` || host === `${API_LOCALHOST}:${port}` ? YES : NO;
}

function presented(exchange: Exchange): Text {
    const token = exchange.request.headers['x-auth-token'];
    return must(parseText(typeof token === 'string' ? token : ''));
}

export function guard(exchange: Exchange, pathname: Text, credentials: Credentials): Verdict {
    if (exchange.listener === 'socket') { return PASS; }
    if (hostOk(exchange, credentials) === NO) { return { kind: 'refuse', word: 'bad-host' }; }
    if (!pathname.startsWith(API_ROOT)) { return PASS; }
    if (isOpenPath(must(parseText(exchange.request.method ?? '')), pathname) === YES) { return PASS; }
    return same(presented(exchange), must(parseText(credentials.token))) === YES ? PASS : { kind: 'refuse', word: 'unauthorized' };
}
