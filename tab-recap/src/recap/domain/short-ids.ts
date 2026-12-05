import { countOf, textOf, type Count, type FactId, type Text } from '@stateforge-labs/session-ledger';

const DIGEST_HEX = countOf(16);
const WORD = (1n << 64n) - 1n;
const BASIS = 0xcbf29ce484222325n;
const PRIME = 0x100000001b3n;
const MIX_A = 0xff51afd7ed558ccdn;
const MIX_B = 0xc4ceb9fe1a85ec53n;
const TYPED = /^#?([0-9a-f]+)$/u;

type Ordering = -1 | 0 | 1;

export interface ShortIds {
    of(fact: FactId): Text;
    find(typed: Text): FactId | null;
}

interface Digested {
    readonly id: FactId;
    readonly digest: Text;
}

const digestOf = (id: FactId): Text => {
    let hash = BASIS;
    for (const byte of new TextEncoder().encode(id)) {
        hash = ((hash ^ BigInt(byte)) * PRIME) & WORD;
    }
    hash ^= hash >> 33n;
    hash = (hash * MIX_A) & WORD;
    hash ^= hash >> 33n;
    hash = (hash * MIX_B) & WORD;
    hash ^= hash >> 33n;
    return textOf(hash.toString(16).padStart(DIGEST_HEX, '0'));
};

const sharedLength = (a: Text, b: Text): Count => {
    let at = 0;
    while (at < a.length && a[at] === b[at]) {
        at += 1;
    }
    return countOf(at);
};

const byDigest = (a: Digested, b: Digested): Ordering => {
    if (a.digest === b.digest) {
        return 0;
    }
    return a.digest < b.digest ? -1 : 1;
};

export const shortIdsOf = (facts: readonly FactId[], minimum: Count): ShortIds => {
    const digests = [...new Set(facts)].map((id): Digested => ({ id, digest: digestOf(id) })).toSorted(byDigest);
    const lengths = new Map<FactId, Count>();
    digests.forEach((entry, at) => {
        const before = digests[at - 1];
        const after = digests[at + 1];
        const shared = Math.max(before === undefined ? 0 : sharedLength(before.digest, entry.digest), after === undefined ? 0 : sharedLength(after.digest, entry.digest));
        lengths.set(entry.id, countOf(Math.min(DIGEST_HEX, Math.max(minimum, shared + 1))));
    });
    return {
        of: (fact): Text => textOf(`#${digestOf(fact).slice(0, lengths.get(fact) ?? minimum)}`),
        find: (typed): FactId | null => {
            const wanted = TYPED.exec(typed.trim().toLowerCase())?.[1];
            if (wanted === undefined || wanted.length < minimum || wanted.length > DIGEST_HEX) {
                return null;
            }
            const found = digests.filter((entry) => entry.digest.startsWith(wanted));
            return found.length === 1 ? (found[0]?.id ?? null) : null;
        },
    };
};
