import { capabilityValueTyped, type SettingCheck, type TokenValue } from '@stateforge-labs/herdr-sdk/pane-tokens';
import { EXCHANGES } from '#src/protocol/exchanges/index.ts';
import { handoff } from '#src/protocol/exchanges/handoff.ts';
import { KINDS_VERSION } from '#src/protocol/kinds.ts';
import { must } from '@stateforge-labs/session-ledger';

export const PROTOCOL_VERSION = '1';
export const capabilityValueOf = (isOn: SettingCheck): TokenValue => must(capabilityValueTyped(EXCHANGES, KINDS_VERSION, isOn));
export const CAPABILITY_VALUE: TokenValue = must(capabilityValueTyped(EXCHANGES.filter((exchange) => exchange.optIn !== handoff.optIn), KINDS_VERSION));
