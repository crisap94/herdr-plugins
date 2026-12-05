import { textOf, type Text } from '@stateforge-labs/session-ledger';
import type { Handler } from './call.ts';
import { sendFailure, sendJson } from './reply.ts';

function setOf(body: Text): readonly (readonly [Text, Text | null])[] {
    let parsed: unknown;
    try {
        parsed = JSON.parse(body);
    } catch {
        return [];
    }
    const top = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? Object.fromEntries(Object.entries(parsed)) : null;
    const set: unknown = top === null ? null : top['set'];
    const entries = typeof set === 'object' && set !== null && !Array.isArray(set) ? Object.entries(set) : [];
    return entries.map(([id, value]): readonly [Text, Text | null] => [textOf(id), typeof value === 'string' ? textOf(value) : null]);
}

function assignmentsIn(body: Text): ReadonlyMap<Text, Text> | null {
    const entries = setOf(body);
    const values = entries.flatMap(([id, value]) => (value === null ? [] : [[id, value] as const]));
    return entries.length === 0 || values.length !== entries.length ? null : new Map(values);
}

export const settingsReadHandler: Handler = (call, context) => {
    if (context.settings === undefined) { return sendFailure(call.response, 503, 'unavailable'); }
    sendJson(call.response, 200, context.settings.read());
};

export const settingsSaveHandler: Handler = (call, context) => {
    if (context.settings === undefined) { return sendFailure(call.response, 503, 'unavailable'); }
    const assignments = assignmentsIn(call.body);
    if (assignments === null) { return sendFailure(call.response, 400, 'bad-request'); }
    sendJson(call.response, 200, context.settings.save(assignments).body);
};
