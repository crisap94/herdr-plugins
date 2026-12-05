import { countOf, textOf, type Count, type Fact, type Instant, type Section, type Text } from '@stateforge-labs/session-ledger';

export interface ProposalLimits {
    readonly pendingPerSession: Count;
    readonly roundsPerProposal: Count;
    readonly reviewsPerHour: Count;
    readonly argumentChars: Count;
}

export const REASON_WORDS: Count = countOf(24);

export type Standing = 'pending' | 'accepted' | 'rejected' | 'asked';

export type Refusal = 'too-many-pending' | 'too-many-reviews' | 'rounds' | 'unknown-reply' | 'decision-needs-why' | 'unknown-fact' | 'fact-closed' | 'no-task' | 'task-ambiguous';

export interface Parent {
    readonly chain: Count;
    readonly standing: Standing;
}

export interface Link {
    readonly id: Text;
    readonly parent: Text | null;
    readonly round: Count;
}

export const HOUR_MS = 3_600_000;

function rootOf(links: readonly Link[], from: Link): Text {
    const byId = new Map(links.map((link) => [link.id, link] as const));
    const seen = new Set<Text>([from.id]);
    let root = from;
    while (root.parent !== null) {
        const up = byId.get(root.parent);
        if (up === undefined || seen.has(up.id)) {
            break;
        }
        seen.add(up.id);
        root = up;
    }
    return root.id;
}

export function chainRound(links: readonly Link[], from: Link): Count {
    const root = rootOf(links, from);
    return countOf(Math.max(from.round, ...links.filter((link) => rootOf(links, link) === root).map((link) => link.round)));
}

export type Round = { readonly kind: 'round'; readonly round: Count } | { readonly kind: 'refused'; readonly reason: Refusal };

export type TaskChoice = { readonly kind: 'task'; readonly key: Text } | { readonly kind: 'refused'; readonly reason: Refusal };

export type Target = { readonly kind: 'target'; readonly fact: Fact } | { readonly kind: 'refused'; readonly reason: Refusal } | { readonly kind: 'protected' };

const PROTECTED: ReadonlySet<Section> = new Set<Section>(['goal', 'rules']);

export function roundOf(parent: Parent | null, limits: ProposalLimits): Round {
    if (parent === null) {
        return { kind: 'round', round: countOf(1) };
    }
    if (parent.standing === 'pending' || parent.standing === 'accepted') {
        return { kind: 'refused', reason: 'unknown-reply' };
    }
    return parent.chain + 1 > limits.roundsPerProposal ? { kind: 'refused', reason: 'rounds' } : { kind: 'round', round: countOf(parent.chain + 1) };
}

export function budgetFor(opened: readonly Instant[], now: Instant, limits: ProposalLimits): Refusal | null {
    return opened.filter((at) => at > now - HOUR_MS).length >= limits.reviewsPerHour ? 'too-many-reviews' : null;
}

export function roomFor(pending: Count, limits: ProposalLimits): Refusal | null {
    return pending >= limits.pendingPerSession ? 'too-many-pending' : null;
}

export function decisionRefusal(section: Section, why: Text | null): Refusal | null {
    return section === 'decisions' && (why === null || why.trim() === '') ? 'decision-needs-why' : null;
}

export function targetOf(fact: Fact | null): Target {
    if (fact === null) {
        return { kind: 'refused', reason: 'unknown-fact' };
    }
    if (fact.state === 'closed') {
        return { kind: 'refused', reason: 'fact-closed' };
    }
    return PROTECTED.has(fact.section) ? { kind: 'protected' } : { kind: 'target', fact };
}

export function taskOf(keys: readonly Text[]): TaskChoice {
    const distinct = [...new Set(keys)];
    const [only] = distinct;
    if (only === undefined) {
        return { kind: 'refused', reason: 'no-task' };
    }
    return distinct.length === 1 ? { kind: 'task', key: only } : { kind: 'refused', reason: 'task-ambiguous' };
}

export function argumentOf(argument: Text, limits: ProposalLimits): Text {
    return textOf(Array.from(argument.trim()).slice(0, limits.argumentChars).join(''));
}

export function wordsOf(reason: Text): Count {
    const trimmed = reason.trim();
    return countOf(trimmed === '' ? 0 : trimmed.split(/\s+/u).length);
}

export type Fit = 'fits' | 'empty' | 'long';

export function reasonFit(reason: Text): Fit {
    const words = wordsOf(reason);
    if (words === 0) {
        return 'empty';
    }
    return words > REASON_WORDS ? 'long' : 'fits';
}
