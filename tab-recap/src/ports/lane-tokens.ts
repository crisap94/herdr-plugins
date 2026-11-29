import { type TokenName, type TokenValue } from '@stateforge-labs/herdr-sdk/pane-tokens';
import type { SessionKey } from '#src/recap/domain/ids.ts';
import type { Milliseconds } from '@stateforge-labs/session-ledger';
import type { Done } from './columns.ts';

export type LaneTokenMap = ReadonlyMap<TokenName, TokenValue | null>;

export interface LaneTokenReporter {
    report(pane: SessionKey, tokens: LaneTokenMap, ttlMs: Milliseconds): Promise<Done>;
}
