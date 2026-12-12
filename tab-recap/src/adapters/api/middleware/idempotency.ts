import { must, parseNonEmptyText, textOf, type Instant, type NonEmptyText, type Text } from '@stateforge-labs/session-ledger';
import { NO, YES, type Flag } from '#src/recap/domain/gui-tab-parts.ts';
import type { IncomingMessage } from 'node:http';
import { errorRow, IDEMPOTENCY_TTL_MS, type ErrorWord, type OperationId } from '#src/wire/api/index.ts';
import type { ApiContext } from '../call.ts';
import type { RouteAnswer, RouteHandler, RouteRequest } from '../routes/types.ts';
import { fail } from './errors.ts';

interface Stored {
    readonly body: Text;
    readonly at: Instant;
    readonly answer: Promise<RouteAnswer>;
}

type Held = Map<Text, Stored>;

const stores = new WeakMap<ApiContext, Held>();

export function keyOf(request: IncomingMessage): NonEmptyText | null {
    const given = request.headers['idempotency-key'];
    return typeof given === 'string' && given !== '' ? must(parseNonEmptyText(given)) : null;
}

export function withKey(request: RouteRequest, next: (request: RouteRequest) => Promise<RouteAnswer>): Promise<RouteAnswer> {
    return next(request);
}

function storeOf(context: ApiContext): Held {
    const held = stores.get(context) ?? new Map<Text, Stored>();
    stores.set(context, held);
    const now = context.now();
    for (const [scope, stored] of held) {
        if (now - stored.at >= IDEMPOTENCY_TTL_MS) { held.delete(scope); }
    }
    return held;
}

const scopeOf = (operation: OperationId, request: RouteRequest, key: NonEmptyText): Text => {
    const params = [...request.params].toSorted(([left], [right]) => (left < right ? -1 : 1)).map(([name, value]) => `${name}=${value}`).join('&');
    return textOf(`${operation}\u0000${params}\u0000${key}`);
};

const isFinal = (answer: RouteAnswer): Flag => (answer.kind !== 'error' || errorRow(answer.word).status < 500 ? YES : NO);

export type ServerFailure = 'keep-5xx' | 'drop-5xx';

export interface Retries {
    readonly onServerFailure: ServerFailure;
    readonly words: readonly ErrorWord[];
}

const DROPS_5XX: Retries = { onServerFailure: 'drop-5xx', words: [] };

const isRetry = (answer: RouteAnswer, retries: Retries): Flag => (answer.kind === 'error' && retries.words.includes(answer.word) ? YES : NO);

export function idempotent(operation: OperationId, handler: RouteHandler, retries: Retries = DROPS_5XX): RouteHandler {
    return async (request, context): Promise<RouteAnswer> => {
        const { idempotencyKey: key } = request;
        if (key === null) { return handler(request, context); }
        const held = storeOf(context);
        const scope = scopeOf(operation, request, key);
        const found = held.get(scope);
        if (found !== undefined) { return found.body === request.body ? found.answer : fail('idempotency-key-reused'); }
        const answer = handler(request, context);
        held.set(scope, { body: request.body, at: context.now(), answer });
        try {
            const settled = await answer;
            if ((retries.onServerFailure === 'drop-5xx' && isFinal(settled) === NO) || isRetry(settled, retries) === YES) { held.delete(scope); }
            return settled;
        } catch (error) {
            held.delete(scope);
            throw error;
        }
    };
}
