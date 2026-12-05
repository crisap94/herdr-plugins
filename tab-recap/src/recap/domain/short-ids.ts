import { countOf, textOf, type Count, type FactId, type Text } from '@stateforge-labs/session-ledger';

const DIGEST_HEX = countOf(16);
const WORD = (1n << 64n) - 1n;
const BASIS = 0xcbf29ce484222325n;
const PRIME = 0x100000001b3n;
const MIX_A = 0xff51afd7ed558ccdn;
const MIX_B = 0xc4ceb9fe1a85ec53n;
const TYPED = /^#?([0-9a-f]+)$/u;
const TYPED_PROPOSAL = /^#?p([0-9a-f]+)$/u;

type Ordering = -1 | 0 | 1;

export interface ShortIds {
    of(fact: FactId): Text;
    find(typed: Text): FactId | null;
}

export interface ShortProposals {
    of(proposal: Text): Text;
    find(typed: Text): Text | null;
}

const PROPOSAL_MARK = 'p';

interface Digested {
    readonly id: Text;
    readonly digest: Text;
}

const digestOf = (id: Text): Text => {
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

interface Index {
    of(id: Text): Text;
    find(wanted: Text | undefined): Text | null;
}

const indexOf = (ids: readonly Text[], minimum: Count): Index => {
    const digests = [...new Set(ids)].map((id): Digested => ({ id, digest: digestOf(id) })).toSorted(byDigest);
    const lengths = new Map<Text, Count>();
    digests.forEach((entry, at) => {
        const before = digests[at - 1];
        const after = digests[at + 1];
        const shared = Math.max(before === undefined ? 0 : sharedLength(before.digest, entry.digest), after === undefined ? 0 : sharedLength(after.digest, entry.digest));
        lengths.set(entry.id, countOf(Math.min(DIGEST_HEX, Math.max(minimum, shared + 1))));
    });
    return {
        of: (id): Text => textOf(digestOf(id).slice(0, lengths.get(id) ?? minimum)),
        find: (wanted): Text | null => {
            if (wanted === undefined || wanted.length < minimum || wanted.length > DIGEST_HEX) {
                return null;
            }
            const found = digests.filter((entry) => entry.digest.startsWith(wanted));
            return found.length === 1 ? (found[0]?.id ?? null) : null;
        },
    };
};

const typedOf = (pattern: RegExp, typed: Text): Text | undefined => {
    const wanted = pattern.exec(typed.trim().toLowerCase())?.[1];
    return wanted === undefined ? undefined : textOf(wanted);
};

export const shortIdsOf = (facts: readonly FactId[], minimum: Count): ShortIds => {
    const index = indexOf(facts.map((id) => textOf(id)), minimum);
    const known = new Map(facts.map((id): readonly [Text, FactId] => [textOf(id), id]));
    return {
        of: (fact): Text => textOf(`#${index.of(textOf(fact))}`),
        find: (typed): FactId | null => {
            const found = index.find(typedOf(TYPED, typed));
            return found === null ? null : (known.get(found) ?? null);
        },
    };
};

export const shortProposalsOf = (proposals: readonly Text[], minimum: Count): ShortProposals => {
    const index = indexOf(proposals, minimum);
    return {
        of: (proposal): Text => textOf(`#${PROPOSAL_MARK}${index.of(proposal)}`),
        find: (typed): Text | null => index.find(typedOf(TYPED_PROPOSAL, typed)),
    };
};
