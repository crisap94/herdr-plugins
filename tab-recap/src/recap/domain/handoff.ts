import { exchangeName } from '@stateforge-labs/herdr-sdk/pane-tokens';
import { must } from '@stateforge-labs/session-ledger';

export const HANDOFF_EXCHANGE = must(exchangeName('handoff'));
