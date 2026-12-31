import type { IncomingMessage } from 'node:http';
import { must, parseNonEmptyText, parseText, type Count, type NonEmptyText, type Text } from '@stateforge-labs/session-ledger';
import { parseBody, type BodyMap, type BodyOperation } from '#src/wire/api/index.ts';
import { API_BODY_CAP } from '../constants.ts';
import type { RouteAnswer } from '../routes/types.ts';
import { fail } from './errors.ts';

export type BodyRead = { readonly kind: 'read'; readonly body: Text } | { readonly kind: 'too-large' };

export type JsonCheck = { readonly kind: 'json' } | { readonly kind: 'refused'; readonly answer: RouteAnswer };

export type Validated<T> = { readonly kind: 'ok'; readonly value: T } | { readonly kind: 'refused'; readonly answer: RouteAnswer };

const JSON_TYPE = /^application\/(?:[\w.+-]+\+)?json$/iu;

export async function readBody(request: IncomingMessage, cap: Count = API_BODY_CAP): Promise<BodyRead> {
    if (Number(request.headers['content-length'] ?? 0) > cap) { return { kind: 'too-large' }; }
    const pieces: Buffer[] = [];
    let size = 0;
    try {
        for await (const chunk of request) {
            const piece: unknown = chunk;
            if (!Buffer.isBuffer(piece)) { continue; }
            size += piece.length;
            if (size > cap) { return { kind: 'too-large' }; }
            pieces.push(piece);
        }
    } catch {
        return { kind: 'too-large' };
    }
    return { kind: 'read', body: must(parseText(Buffer.concat(pieces).toString('utf8'))) };
}

export function jsonCheck(request: IncomingMessage, body: Text): JsonCheck {
    if (body === '') { return { kind: 'json' }; }
    const type = (request.headers['content-type'] ?? '').split(';')[0]?.trim() ?? '';
    if (!JSON_TYPE.test(type)) { return { kind: 'refused', answer: fail('unsupported-media-type') }; }
    try {
        JSON.parse(body);
        return { kind: 'json' };
    } catch {
        return { kind: 'refused', answer: fail('bad-request', must(parseText('the body is not JSON'))) };
    }
}

export function validated<K extends BodyOperation>(operation: K, body: Text): Validated<BodyMap[K]> {
    let raw: unknown;
    try {
        raw = body === '' ? undefined : JSON.parse(body);
    } catch {
        raw = undefined;
    }
    const parsed = parseBody(operation, raw);
    if (parsed.kind === 'ok') { return { kind: 'ok', value: parsed.value }; }
    const detail = new Map(Object.entries(parsed.detail).map(([field, problems]): [NonEmptyText, readonly Text[]] => [must(parseNonEmptyText(field)), problems.map((each) => must(parseText(each)))]));
    return { kind: 'refused', answer: fail('validation', null, detail) };
}
