import { countOf, textOf, type Count, type FactId, type Text } from '@stateforge-labs/session-ledger';

const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';
const SUFFIX_LENGTH = 26;
const HEX_LENGTH = 32;
const HEX = /^[0-9a-f]+$/u;

export const SHORT_ID_MARK = '#';

export const SHORT_HEX_MINIMUM: Count = countOf(6);

function suffixHex(suffix: Text): Text | null {
    if (suffix.length !== SUFFIX_LENGTH || !Array.from(suffix).every((character) => ALPHABET.includes(character))) {
        return null;
    }
    const value = Array.from(suffix).reduce((all, character) => (all << 5n) | BigInt(ALPHABET.indexOf(character)), 0n);
    return textOf(value.toString(16).padStart(HEX_LENGTH, '0'));
}

export function hexOf(id: FactId): Text {
    const hex = id.includes('_') ? suffixHex(textOf(id.slice(id.indexOf('_') + 1))) : null;
    return hex ?? textOf(Array.from(new TextEncoder().encode(id), (byte) => byte.toString(16).padStart(2, '0')).join(''));
}

const commonLength = (a: Text, b: Text): Count => {
    let at = 0;
    while (at < a.length && at < b.length && a[at] === b[at]) {
        at += 1;
    }
    return countOf(at);
};

export function shortHexes(hexes: readonly Text[], minimum: Count = SHORT_HEX_MINIMUM): ReadonlyMap<Text, Text> {
    const sorted = [...new Set(hexes)].toSorted();
    return new Map(sorted.map((hex, at): readonly [Text, Text] => {
        const before = at === 0 ? 0 : commonLength(hex, sorted[at - 1] ?? hex);
        const after = commonLength(hex, sorted[at + 1] ?? textOf(''));
        return [hex, textOf(hex.slice(0, Math.max(minimum, before + 1, after + 1)))];
    }));
}

export function prefixOf(typed: Text): Text {
    const bare = typed.trim().toLowerCase();
    return textOf(bare.startsWith(SHORT_ID_MARK) ? bare.slice(SHORT_ID_MARK.length) : bare);
}

export function resolveHex(hexes: readonly Text[], typed: Text, minimum: Count = SHORT_HEX_MINIMUM): Text | null {
    const prefix = prefixOf(typed);
    if (prefix.length < minimum || !HEX.test(prefix)) {
        return null;
    }
    const found = [...new Set(hexes.filter((hex) => hex.startsWith(prefix)))];
    return found.length === 1 ? (found[0] ?? null) : null;
}

export const shortIdText = (short: Text): Text => textOf(`${SHORT_ID_MARK}${short}`);
