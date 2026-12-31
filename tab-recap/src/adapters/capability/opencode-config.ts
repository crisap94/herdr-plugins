import { isFields } from '@stateforge-labs/herdr-sdk/core';
import { parseCount, parseText, type Count, type Text } from '@stateforge-labs/session-ledger';

export type OpencodeProviderLimits = ReadonlyMap<Text, Count>;

export function parseOpencodeConfig(text: Text): OpencodeProviderLimits {
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        return new Map();
    }
    const providers = isFields(parsed) && isFields(parsed['provider']) ? Object.entries(parsed['provider']) : [];
    const pairs = providers.flatMap(([providerId, provider]) => {
        const models = isFields(provider) && isFields(provider['models']) ? Object.entries(provider['models']) : [];
        return models.flatMap(([modelId, model]): readonly (readonly [Text, Count])[] => {
            const count = parseCount(isFields(model) && isFields(model['limit']) ? model['limit']['context'] : null);
            const ref = parseText(`${providerId}/${modelId}`);
            return ref.kind === 'ok' && count.kind === 'ok' && count.value > 0 ? [[ref.value, count.value]] : [];
        });
    });
    return new Map(pairs);
}
