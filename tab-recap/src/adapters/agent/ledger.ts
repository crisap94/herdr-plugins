import { countOf, type Fact, type Instant, type Text, type Unknown } from '@stateforge-labs/session-ledger';
import { idsOfCaller } from '#src/recap/application/agent-ids.ts';
import type { GuardedLedger, GuardedRecapRecords } from '#src/ports/guarded-reads.ts';
import { isUnknownRead } from '#src/ports/guarded-reads.ts';
import type { AgentCaller, AgentLedger, CallerFacts } from '#src/ports/agent-tools.ts';
import { callerFactsOf } from './closed-window.ts';
import { shortIdsOf } from '#src/recap/domain/short-ids.ts';
import { AGENT_LIMITS } from '#src/wire/agent/contract.ts';

export interface LedgerParts {
    readonly records: Pick<GuardedRecapRecords, 'readRecap'>;
    readonly ledger: Pick<GuardedLedger, 'allOf'>;
    readonly now: () => Instant;
}

export class StoreAgentLedger implements AgentLedger {
    private readonly parts: LedgerParts;

    constructor(parts: LedgerParts) {
        this.parts = parts;
    }

    factsOf(caller: AgentCaller): CallerFacts | Unknown {
        const recap = this.parts.records.readRecap(caller.scope);
        if (isUnknownRead(recap)) {
            return recap;
        }
        const all: Fact[] = [];
        for (const task of (recap?.tasks ?? []).filter((each) => each.sessions.includes(caller.key))) {
            const found = this.parts.ledger.allOf({ scope: caller.scope, key: task.id });
            if (isUnknownRead(found)) {
                return found;
            }
            all.push(...found);
        }
        return callerFactsOf(all, this.parts.now());
    }

    shortIdOf(caller: AgentCaller, fact: Fact['id']): Text {
        const facts = this.factsOf(caller);
        return isUnknownRead(facts) ? shortIdsOf([fact], countOf(AGENT_LIMITS.shortIdHex)).of(fact) : idsOfCaller(facts).of(fact);
    }

    factOf(caller: AgentCaller, shortId: Text): Fact | null {
        const facts = this.factsOf(caller);
        if (isUnknownRead(facts)) {
            return null;
        }
        const id = idsOfCaller(facts).find(shortId);
        return [...facts.open, ...facts.closed].find((fact) => fact.id === id) ?? null;
    }
}
