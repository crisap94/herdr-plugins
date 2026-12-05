import type { Fact, Text } from '@stateforge-labs/session-ledger';
import type { CallerFacts } from '#src/ports/agent-tools.ts';
import { idsOfCaller } from './agent-ids.ts';
import type { ShownFact } from './proposal-review-input.ts';

const everyFact = (facts: CallerFacts): readonly Fact[] => [...facts.open, ...facts.closed];

export function shownOf(facts: CallerFacts): readonly ShownFact[] {
    const ids = idsOfCaller(facts);
    return everyFact(facts).map((fact) => ({ fact, short: ids.of(fact.id) }));
}

export function factByShort(facts: CallerFacts, typed: Text): Fact | null {
    const id = idsOfCaller(facts).find(typed);
    return everyFact(facts).find((fact) => fact.id === id) ?? null;
}

export const shortOf = (facts: CallerFacts, fact: Fact): Text => idsOfCaller(facts).of(fact.id);
