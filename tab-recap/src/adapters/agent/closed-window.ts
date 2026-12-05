import { CLOSED_SHOWN_MS, instant, type Fact, type Instant } from '@stateforge-labs/session-ledger';
import type { CallerFacts } from '#src/ports/agent-tools.ts';

export function callerFactsOf(facts: readonly Fact[], now: Instant): CallerFacts {
    const since = instant(now - CLOSED_SHOWN_MS);
    return {
        open: facts.filter((fact) => fact.state === 'open'),
        closed: facts.filter((fact) => fact.state === 'closed' && (fact.closedAt ?? 0) >= since),
    };
}
