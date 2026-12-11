import type { ApiErrorJson } from './errors.ts';
import type { OperationId } from './routes.ts';
import type { HealthJson, OldHealthJson } from './types.ts';

export type Endpoint = { readonly kind: 'socket'; readonly path: string } | { readonly kind: 'tcp'; readonly port: number; readonly token: string };
export interface Discovery { readonly port: number; readonly token: string; readonly pid: number; readonly startedAt: number; readonly socket?: string }
export type ApiAnswer<T> =
    | { readonly kind: 'ok'; readonly status: 200 | 202 | 204; readonly body: T; readonly requestId: string }
    | { readonly kind: 'refused'; readonly status: number; readonly body: ApiErrorJson; readonly requestId: string }
    | { readonly kind: 'down'; readonly why: 'no-daemon' | 'starting' | 'dropped' };
export interface CallOptions { readonly body?: unknown; readonly query?: Readonly<Record<string, string>>; readonly idempotencyKey?: string; readonly signal?: AbortSignal; readonly timeoutMs?: number }
export interface ApiClient {
    call<T>(id: OperationId, params: Readonly<Record<string, string>>, options?: CallOptions): Promise<ApiAnswer<T>>;
    health(): Promise<HealthJson | OldHealthJson | null>;
}
export type ClientFactory = (endpoint: Endpoint, fetcher?: typeof fetch) => ApiClient;
