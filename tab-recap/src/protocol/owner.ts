import { capabilityToken, must, owner } from '@stateforge-labs/herdr-sdk/pane-tokens';
import type { IdGrammar, Owner, TokenName } from '@stateforge-labs/herdr-sdk/pane-tokens';

export const OWNER: Owner = must(owner('tab-recap'));

export const CAPABILITY_TOKEN: TokenName = capabilityToken(OWNER);

export const COMPACT_ID_GRAMMAR: IdGrammar = 'legacy-length';

export const HANDOFF_ID_GRAMMAR: IdGrammar = 'token-safe';
