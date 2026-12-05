import type { Fact, Text } from '@stateforge-labs/session-ledger';
import type { CallerFacts } from '#src/ports/agent-tools.ts';
import { hexOf, resolveHex, shortHexes, shortIdText } from '#src/recap/domain/short-id.ts';
import type { ShownFact } from './proposal-review-input.ts';

const everyFact = (facts: CallerFacts): readonly Fact[] => [...facts.open, ...facts.closed];

export function shownOf(facts: CallerFacts): readonly ShownFact[] {
    const all = everyFact(facts);
    const shorts = shortHexes(all.map((fact) => hexOf(fact.id)));
    return all.map((fact) => ({ fact, short: shortIdText(shorts.get(hexOf(fact.id)) ?? hexOf(fact.id)) }));
}

export function factByShort(facts: CallerFacts, typed: Text): Fact | null {
    const all = everyFact(facts);
    const hex = resolveHex(all.map((fact) => hexOf(fact.id)), typed);
    return hex === null ? null : (all.find((fact) => hexOf(fact.id) === hex) ?? null);
}

export function shortOf(facts: CallerFacts, fact: Fact): Text {
    return shownOf(facts).find((shown) => shown.fact.id === fact.id)?.short ?? shortIdText(hexOf(fact.id));
}
