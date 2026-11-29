import { answerToken, buildRegistry, ownerTable, tokenName, type Exchange, type OwnerTable, type Registry, type TokenName } from '@stateforge-labs/herdr-sdk/pane-tokens';
import { CAPABILITY_TOKEN } from '#src/protocol/owner.ts';
import { EXCHANGES } from '#src/protocol/exchanges/index.ts';
import { must } from '@stateforge-labs/session-ledger';
import { API_TOKEN, NEEDS_TOKEN, RECAP_TOKEN, SHARE_TOKEN } from './lane-token-names.ts';
import { EVENT_TOKEN } from './event-token.ts';
import { LEASE } from './typing-lease.ts';

const FIXED_OWN_NAMES: readonly TokenName[] = [API_TOKEN, SHARE_TOKEN, RECAP_TOKEN, NEEDS_TOKEN, EVENT_TOKEN, LEASE].map((raw) => must(tokenName(raw)));

export const REGISTRY: Registry = must(buildRegistry(EXCHANGES, [...FIXED_OWN_NAMES, CAPABILITY_TOKEN]));

export const OWNERS: OwnerTable = ownerTable(REGISTRY);

export const answerNameOf = (exchange: Exchange): TokenName => must(answerToken(exchange));

export const ANSWER_TOKENS: readonly TokenName[] = EXCHANGES.map(answerNameOf);
