import { wireText, type RequestId, type TokenMap, type WireText } from '@stateforge-labs/herdr-sdk/pane-tokens';
import { must } from '@stateforge-labs/session-ledger';
import { parseAskId } from '#src/recap/domain/compact-request.ts';

export const wireOf = (tokens: TokenMap): ReadonlyMap<WireText, WireText> => {
    const wire = new Map<WireText, WireText>();
    for (const [name, raw] of Object.entries(tokens)) {
        const key = wireText(name);
        const value = wireText(raw);
        if (key.kind === 'ok' && value.kind === 'ok') {
            wire.set(key.value, value.value);
        }
    }
    return wire;
};

export const askOf = (raw: string): RequestId => {
    const id = parseAskId(raw);
    if (id === null) {
        throw new RangeError(`not an ask id: ${raw}`);
    }
    return id;
};

export const stageOf = (raw: string): WireText => must(wireText(raw));
