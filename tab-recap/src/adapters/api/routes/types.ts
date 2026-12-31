import type { NonEmptyText, Text } from '@stateforge-labs/session-ledger';
import type { ErrorWord, Feature, OperationId } from '#src/wire/api/index.ts';
import type { ApiContext } from '../call.ts';

export type RouteGroupName = Feature | 'health';
export type ErrorDetail = Text | ReadonlyMap<NonEmptyText, readonly Text[]>;

export interface RouteRequest {
    readonly params: ReadonlyMap<NonEmptyText, Text>;
    readonly query: URLSearchParams;
    readonly body: Text;
    readonly requestId: NonEmptyText;
    readonly listener: 'socket' | 'tcp';
    readonly idempotencyKey: NonEmptyText | null;
    readonly gone: AbortSignal;
}

export type RouteAnswer =
    | { readonly kind: 'json'; readonly status: 200 | 202; readonly body: Text }
    | { readonly kind: 'empty' }
    | { readonly kind: 'error'; readonly word: ErrorWord; readonly message: Text | null; readonly detail: ErrorDetail | null };

export type RouteHandler = (request: RouteRequest, context: ApiContext) => Promise<RouteAnswer>;

export interface GroupRoutes {
    readonly group: RouteGroupName;
    readonly handlers: Readonly<Partial<Record<OperationId, RouteHandler>>>;
}
