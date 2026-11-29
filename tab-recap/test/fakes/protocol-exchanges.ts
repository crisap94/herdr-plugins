import { answerStage, answerWrite, buildRegistry, capabilityValueTyped, defineExchange, exchangeName, exchangeVersion, fieldName, flagText, requestPrefix, takeRequests, timingMs, timingName, tokenName, toolName, wireText, type Exchange, type ExchangeName, type ExchangeVersion, type OptIn, type Refusal, type Registry, type RequestFields, type RequestId, type Taking, type TokenMap, type TokenName, type TokenValue, type TokenWrite, type ToolName } from '@stateforge-labs/herdr-sdk/pane-tokens';
import { CAPABILITY_TOKEN, OWNER } from '#src/protocol/owner.ts';
import { wireOf } from './wire-tokens.ts';
import type { Result } from '@stateforge-labs/session-ledger';

export function unwrap<T, E>(result: Result<T, E>): T {
    if (result.kind === 'err') {
        throw new Error(`refused: ${JSON.stringify(result.error)}`);
    }
    return result.value;
}

export type SeenCheck = (exchange: ExchangeName, tool: ToolName, id: RequestId) => boolean;

export function take(registry: Registry, tokens: TokenMap, seen: SeenCheck): Taking {
    return takeRequests(registry, wireOf(tokens), (exchange, tool, id) => (seen(exchange, tool, id) ? 'seen' : 'fresh'));
}

export function answer(exchange: Exchange, id: RequestId, stage: string): Result<TokenWrite, Refusal> {
    const text = wireText(stage);
    return text.kind === 'err' ? text : answerWrite(exchange, id, text.value);
}

export function capabilityValue(exchanges: readonly Exchange[], kindsVersion: ExchangeVersion, isOn: (setting: OptIn) => boolean = () => true): Result<TokenValue, Refusal> {
    return capabilityValueTyped(exchanges, kindsVersion, (setting) => (isOn(setting) ? 'on' : 'off'));
}

export const nameOf = (raw: string): TokenName => unwrap(tokenName(raw));

export const toolOf = (raw: string): ToolName => unwrap(toolName(raw));

export const parsedOf = (exchange: Exchange, raw: string): RequestFields => {
    const taken = take(registryOf([exchange]), { [`${exchange.requestPrefix}probe`]: raw }, () => false).taken[0];
    if (taken === undefined) {
        throw new Error(`refused: ${raw}`);
    }
    return taken.value;
};

export const compactLike: Exchange = defineExchange({
    owner: OWNER,
    name: unwrap(exchangeName('compact')),
    version: unwrap(exchangeVersion(1)),
    requestPrefix: unwrap(requestPrefix('compact-req-')),
    request: [
        { kind: 'id', grammar: 'legacy-length' },
        { kind: 'rest', name: unwrap(fieldName('note')), optional: true, maxChars: null },
    ],
    answerStages: ['queued', 'running', 'done'].map((stage) => unwrap(answerStage(stage))),
    failureReasons: ['bad-id', 'interrupted', 'error'],
    events: [],
    optIn: null,
    timing: {},
    truncatesAnswer: true,
});

export const handoffLike: Exchange = defineExchange({
    owner: OWNER,
    name: unwrap(exchangeName('handoff')),
    version: unwrap(exchangeVersion(1)),
    requestPrefix: unwrap(requestPrefix('handoff-req-')),
    request: [
        { kind: 'id', grammar: 'token-safe' },
        { kind: 'word', name: unwrap(fieldName('target')), optional: false },
        { kind: 'flag', name: unwrap(fieldName('urgent')), text: unwrap(flagText('urgent')) },
    ],
    answerStages: ['queued', 'running', 'done'].map((stage) => unwrap(answerStage(stage))),
    failureReasons: ['bad-id', 'interrupted', 'error'],
    events: [],
    optIn: null,
    timing: { [unwrap(timingName('deadline-ms'))]: unwrap(timingMs(60000)) },
    truncatesAnswer: false,
});

export const registryOf = (exchanges: readonly Exchange[]): Registry => unwrap(buildRegistry(exchanges, [CAPABILITY_TOKEN]));
