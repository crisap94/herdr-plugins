export type ErrorWord =
    | 'validation' | 'bad-request' | 'note-too-long' | 'reply-too-long' | 'empty-reply'
    | 'unauthorized' | 'bad-host'
    | 'not-found' | 'unknown-tab' | 'unknown-pane' | 'unknown-need' | 'unknown-compaction' | 'unknown-handoff' | 'unknown-host'
    | 'method-not-allowed'
    | 'not-a-need' | 'not-open' | 'not-a-lane' | 'typing-busy' | 'blocked' | 'handoff-refused' | 'setup-busy' | 'unsupported' | 'idempotency-key-reused'
    | 'payload-too-large' | 'unsupported-media-type' | 'too-many-leases'
    | 'internal' | 'unavailable' | 'daemon-stopping' | 'source-unavailable';
export type HttpStatus = 400 | 401 | 403 | 404 | 405 | 409 | 413 | 415 | 429 | 500 | 503;
export interface ErrorRow { readonly code: number; readonly error: ErrorWord; readonly status: HttpStatus }
export interface ApiErrorJson { readonly code: number; readonly error: ErrorWord; readonly message: string; readonly detail?: Readonly<Record<string, readonly string[]>> | string }

export const ERROR_ROWS: readonly ErrorRow[] = [
    { code: 400001, error: 'validation', status: 400 },
    { code: 400002, error: 'bad-request', status: 400 },
    { code: 400003, error: 'note-too-long', status: 400 },
    { code: 400004, error: 'reply-too-long', status: 400 },
    { code: 400005, error: 'empty-reply', status: 400 },
    { code: 401001, error: 'unauthorized', status: 401 },
    { code: 403001, error: 'bad-host', status: 403 },
    { code: 404001, error: 'not-found', status: 404 },
    { code: 404002, error: 'unknown-tab', status: 404 },
    { code: 404003, error: 'unknown-pane', status: 404 },
    { code: 404004, error: 'unknown-need', status: 404 },
    { code: 404005, error: 'unknown-compaction', status: 404 },
    { code: 404006, error: 'unknown-handoff', status: 404 },
    { code: 404007, error: 'unknown-host', status: 404 },
    { code: 405001, error: 'method-not-allowed', status: 405 },
    { code: 409001, error: 'not-a-need', status: 409 },
    { code: 409002, error: 'not-open', status: 409 },
    { code: 409003, error: 'not-a-lane', status: 409 },
    { code: 409004, error: 'typing-busy', status: 409 },
    { code: 409005, error: 'blocked', status: 409 },
    { code: 409006, error: 'handoff-refused', status: 409 },
    { code: 409007, error: 'setup-busy', status: 409 },
    { code: 409008, error: 'unsupported', status: 409 },
    { code: 409009, error: 'idempotency-key-reused', status: 409 },
    { code: 413001, error: 'payload-too-large', status: 413 },
    { code: 415001, error: 'unsupported-media-type', status: 415 },
    { code: 429001, error: 'too-many-leases', status: 429 },
    { code: 500001, error: 'internal', status: 500 },
    { code: 503001, error: 'unavailable', status: 503 },
    { code: 503002, error: 'daemon-stopping', status: 503 },
    { code: 503003, error: 'source-unavailable', status: 503 },
];

const INTERNAL: ErrorRow = { code: 500001, error: 'internal', status: 500 };

export function errorRow(word: ErrorWord): ErrorRow {
    const found = ERROR_ROWS.find((each) => each.error === word);
    return found ?? INTERNAL;
}

export function errorJson(word: ErrorWord, message: string, detail?: ApiErrorJson['detail']): ApiErrorJson {
    const { code, error } = errorRow(word);
    return detail === undefined ? { code, error, message } : { code, error, message, detail };
}
