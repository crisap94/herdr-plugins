import type { ApiAnswer, ApiClient, CallOptions, ClientFactory, Endpoint } from './client-types.ts';
import { errorJson } from './errors.ts';
import type { ApiErrorJson } from './errors.ts';
import { pathOf } from './match.ts';
import { ROUTES } from './routes.ts';
import type { OperationId, RouteRow } from './routes.ts';
import type { HealthJson, OldHealthJson } from './types.ts';

type Reviver<T> = (key: string, value: T) => T;

const NO_DAEMON_CODES: ReadonlySet<string> = new Set(['ENOENT', 'ECONNREFUSED']);
const HEALTH_TIMEOUT_MS = 2000;
const decode: <T>(raw: string, reviver?: Reviver<T>) => T = JSON.parse;
const textOf = (raw: string): string => (raw === '' ? 'null' : raw);
const codeOf = (error: Error): string => ('code' in error && typeof error.code === 'string' ? error.code : '');

const refusal = (status: number, requestId: string, body: ApiErrorJson): ApiAnswer<never> => ({ kind: 'refused', status, body, requestId });
const missingParam = (field: string): ApiAnswer<never> => refusal(400, '', errorJson('validation', 'a path parameter is missing', { [field]: ['is required'] }));
const downOf = (error: Error): ApiAnswer<never> => ({ kind: 'down', why: NO_DAEMON_CODES.has(codeOf(error)) ? 'no-daemon' : 'dropped' });

function signalOf(options: CallOptions): AbortSignal | null {
    const signals = [options.signal, options.timeoutMs === undefined ? undefined : AbortSignal.timeout(options.timeoutMs)].filter((each) => each !== undefined);
    return signals.length === 0 ? null : AbortSignal.any(signals);
}

function headersOf(endpoint: Endpoint, options: CallOptions): Headers {
    const headers = new Headers(options.idempotencyKey === undefined ? {} : { 'Idempotency-Key': options.idempotencyKey });
    if (endpoint.kind === 'tcp') {
        headers.set('X-Auth-Token', endpoint.token);
    }
    if (options.body !== undefined) {
        headers.set('Content-Type', 'application/json');
    }
    return headers;
}

function refusedOf(status: number, raw: string, requestId: string): ApiAnswer<never> {
    const fallback = refusal(status, requestId, errorJson('internal', `HTTP ${status}`));
    try {
        const body = decode<ApiErrorJson | null>(textOf(raw));
        return body !== null && typeof body.code === 'number' && typeof body.error === 'string' ? refusal(status, requestId, body) : fallback;
    } catch {
        return fallback;
    }
}

async function answerOf<T>(response: Response, route: RouteRow): Promise<ApiAnswer<T>> {
    const requestId = response.headers.get('X-Request-Id') ?? '';
    const raw = await response.text();
    if (response.status !== route.success) {
        return refusedOf(response.status, raw, requestId);
    }
    try {
        return { kind: 'ok', status: route.success, body: decode<T>(textOf(raw)), requestId };
    } catch {
        return refusal(500, requestId, errorJson('internal', 'answer is not JSON'));
    }
}

async function send<T>(endpoint: Endpoint, fetcher: typeof fetch, route: RouteRow, url: string, options: CallOptions): Promise<ApiAnswer<T>> {
    const signal = signalOf(options);
    try {
        const response = await fetcher(url, {
            method: route.method,
            headers: headersOf(endpoint, options),
            ...(endpoint.kind === 'socket' ? { unix: endpoint.path } : {}),
            ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
            ...(signal === null ? {} : { signal }),
        });
        return await answerOf<T>(response, route);
    } catch (error) {
        return downOf(error instanceof Error ? error : new Error('dropped'));
    }
}

export const createClient: ClientFactory = (endpoint: Endpoint, fetcher = fetch): ApiClient => {
    const origin = endpoint.kind === 'socket' ? 'http://localhost' : `http://127.0.0.1:${endpoint.port}`;
    function call<T>(id: OperationId, params: Readonly<Record<string, string>>, options: CallOptions = {}): Promise<ApiAnswer<T>> {
        const where = pathOf(id, params);
        const route = ROUTES.find((row) => row.id === id);
        if (where.kind === 'missing' || route === undefined) {
            return Promise.resolve(missingParam(where.kind === 'missing' ? where.param : id));
        }
        const query = options.query === undefined ? '' : `?${new URLSearchParams(options.query).toString()}`;
        return send<T>(endpoint, fetcher, route, `${origin}${where.path}${query}`, options);
    }
    async function health(): Promise<HealthJson | OldHealthJson | null> {
        const answer = await call<HealthJson | OldHealthJson>('health', {}, { timeoutMs: HEALTH_TIMEOUT_MS });
        return answer.kind === 'ok' ? answer.body : null;
    }
    return { call, health };
};
