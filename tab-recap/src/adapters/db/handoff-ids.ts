import { textOf, type Text } from '@stateforge-labs/session-ledger';
import { uncheckedTypeId } from '#src/recap/domain/type-id.ts';
import { parseHandoffId } from '#src/recap/domain/ids.ts';
import type { HandoffId } from '#src/recap/domain/ids.ts';
import { idOf, typeIdOf } from './typeid.ts';

export const handoffIdOf = (id: Uint8Array): HandoffId => {
    const parsed = parseHandoffId(typeIdOf('handoff', id));
    if (parsed === null) {
        throw new Error('a handoff id must be a TypeID: hnd_ and 26 base32 characters');
    }
    return parsed;
};

export const handoffBytesOf = (id: HandoffId): Uint8Array | null => idOf('handoff', uncheckedTypeId(id));

export function wireIdOf(id: HandoffId): Text | null {
    const bytes = handoffBytesOf(id);
    if (bytes === null) { return null; }
    const hex = Buffer.from(bytes).toString('hex');
    return textOf(`${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`);
}
