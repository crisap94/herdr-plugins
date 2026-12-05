import { countOf, element, instant, leaf, localTime, textOf, turnsOf, type Count, type Entry, type Fact, type Instant, type Text } from '@stateforge-labs/session-ledger';
import type { ProposalCloseWhy, ProposalSection } from '#src/ports/agent-tools.ts';

export const RECENT_CHARS: Count = countOf(12_000);

export interface ReviewClock {
    readonly now: Instant;
    readonly zone: Text;
}

export interface ShownFact {
    readonly short: Text;
    readonly fact: Fact;
}

export type ReviewChange =
    | { readonly kind: 'close'; readonly fact: Text; readonly why: ProposalCloseWhy; readonly text: Text }
    | { readonly kind: 'add'; readonly section: ProposalSection; readonly text: Text; readonly why: Text | null };

export interface ReviewRound {
    readonly round: Count;
    readonly verdict: 'asked' | 'rejected';
    readonly argument: Text;
    readonly reason: Text;
}

export type Evidence = { readonly kind: 'turns'; readonly entries: readonly Entry[] } | { readonly kind: 'unreachable' };

export interface ReviewMaterial {
    readonly name: Text;
    readonly language: Text;
    readonly clock: ReviewClock;
    readonly facts: readonly ShownFact[];
    readonly short: Text;
    readonly round: Count;
    readonly change: ReviewChange;
    readonly argument: Text;
    readonly earlier: readonly ReviewRound[];
    readonly recent: Evidence;
}

const NEST = '\n';

function factOf(shown: ShownFact, clock: ReviewClock): Text {
    const { fact } = shown;
    const at = (ms: Instant): Text => localTime(instant(ms), clock.now, clock.zone);
    return leaf('fact', {
        short: shown.short, section: fact.section, state: fact.state, first: at(fact.firstAt), last: at(fact.lastAt), why: fact.why === null ? null : textOf(fact.why),
        ref: fact.ref === null ? null : textOf(fact.ref), agent: fact.agent === null ? null : textOf(fact.agent), closed: fact.closedWhy, closedat: fact.closedAt === null ? null : at(fact.closedAt),
    }, textOf(fact.text));
}

function proposalOf(material: ReviewMaterial): Text {
    const { change } = material;
    const attrs = change.kind === 'close'
        ? { short: material.short, kind: change.kind, round: material.round, fact: change.fact, why: change.why }
        : { short: material.short, kind: change.kind, round: material.round, section: change.section, why: change.why };
    const body = `${NEST}${leaf('change', {}, change.text)}${NEST}${leaf('argument', {}, material.argument)}${NEST}`;
    return element('proposal', attrs, textOf(body));
}

function roundOf(earlier: ReviewRound): Text {
    return element('round', { round: earlier.round, verdict: earlier.verdict }, textOf(`${NEST}${leaf('argument', {}, earlier.argument)}${NEST}${leaf('reason', {}, earlier.reason)}${NEST}`));
}

function recentOf(evidence: Evidence, clock: ReviewClock): Text {
    if (evidence.kind === 'unreachable') {
        return element('recent', { unreachable: textOf('yes') });
    }
    const turns = turnsOf(evidence.entries, clock, RECENT_CHARS);
    return element('recent', turns.attrs, turns.body);
}

export function reviewInput(material: ReviewMaterial): Text {
    const { clock } = material;
    const rows = material.facts.map((shown) => `${NEST} ${factOf(shown, clock)}`).join('');
    const recent = recentOf(material.recent, clock);
    const body = [
        `${NEST}${element('task', { name: material.name === '' ? null : material.name, language: material.language, now: localTime(clock.now, clock.now, clock.zone) })}`,
        `${NEST}${element('ledger', {}, textOf(rows === '' ? '' : `${rows}${NEST}`))}`,
        `${NEST}${proposalOf(material)}`,
        ...material.earlier.map((earlier) => `${NEST}${roundOf(earlier)}`),
        `${NEST}${recent}${NEST}`,
    ].join('');
    return element('proposal_review_input', { version: countOf(1) }, textOf(body));
}
