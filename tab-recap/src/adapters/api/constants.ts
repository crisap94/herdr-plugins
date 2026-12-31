import { BODY_CAP_BYTES, HOLD_CAP_SECONDS } from '#src/wire/api/index.ts';
import { must } from '@stateforge-labs/session-ledger';
import { parseCount, type Count } from '@stateforge-labs/session-ledger';
import { parseNonEmptyText, parseText, type NonEmptyText, type Text } from '@stateforge-labs/session-ledger';

export const API_ENV: NonEmptyText = must(parseNonEmptyText('TAB_RECAP_API'));
export const API_OFF: NonEmptyText = must(parseNonEmptyText('off'));
export const API_FILE: NonEmptyText = must(parseNonEmptyText('api.json'));
export const API_HOST: NonEmptyText = must(parseNonEmptyText('127.0.0.1'));
export const API_LOCALHOST: NonEmptyText = must(parseNonEmptyText('localhost'));
export const API_ROOT: NonEmptyText = must(parseNonEmptyText('/api/'));
export const API_VERSION: Count = must(parseCount(1));
export const API_TOKEN_BYTES: Count = must(parseCount(32));
export const API_BODY_CAP: Count = must(parseCount(BODY_CAP_BYTES));
export const API_POLL_DEFAULT_S: Count = must(parseCount(25));
export const API_POLL_CAP_S: Count = must(parseCount(HOLD_CAP_SECONDS));
export const API_NO_INDEX: Text = must(parseText('{"version":1,"tabs":[]}'));
export const BUS_RING: Count = must(parseCount(500));
