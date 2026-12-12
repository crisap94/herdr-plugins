import { must, parseText, type Text } from '@stateforge-labs/session-ledger';
import type { CommandResult } from '#src/ports/daemon-commands.ts';
import { errorJson, errorRow, type ApiErrorJson, type ErrorWord, type HttpStatus } from '#src/wire/api/index.ts';
import type { ErrorDetail, RouteAnswer } from './routes/types.ts';

const UNAVAILABLE: ErrorWord = 'unavailable';

export function answerOf<T, R extends ErrorWord>(result: CommandResult<T, R>, ok: (value: T) => RouteAnswer): RouteAnswer {
    if (result.kind === 'ok') {
        return ok(result.value);
    }
    if (result.kind === 'refused') {
        return { kind: 'error', word: result.reason, message: null, detail: result.detail };
    }
    return { kind: 'error', word: UNAVAILABLE, message: null, detail: null };
}

export interface ErrorReply {
    readonly status: HttpStatus;
    readonly body: ApiErrorJson;
}

export function errorReply(word: ErrorWord, message: Text | null, detail: ErrorDetail | null): ErrorReply {
    const text: Text = message ?? must(parseText(word));
    const status = errorRow(word).status;
    if (detail === null) { return { status, body: errorJson(word, text) }; }
    if (typeof detail === 'string') { return { status, body: errorJson(word, text, detail) }; }
    const fields: Record<string, readonly string[]> = {};
    for (const [field, problems] of detail) { fields[field] = problems; }
    return { status, body: errorJson(word, text, fields) };
}
