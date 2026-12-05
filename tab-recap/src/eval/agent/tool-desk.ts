import { must, type Fact, type Text, type Unknown } from '@stateforge-labs/session-ledger';
import type { AgentCaller, AgentCallers, AgentLedger, CallerFacts, Proposals, Submitted } from '#src/ports/agent-tools.ts';
import { AgentTools } from '#src/recap/application/agent-tools.ts';
import { idsOfCaller } from '#src/recap/application/agent-ids.ts';
import { parsePaneId, parseSessionId, parseTabId } from '#src/recap/domain/ids.ts';
import type { AgentCallerClaim } from '#src/wire/agent/contract.ts';

export const EVAL_CLAIM: AgentCallerClaim = { harness: 'eval', pane: null, session: null };

const SCOPE = must(parseTabId('eval:t1'));
const KEY = must(parsePaneId('eval:p1'));

const CALLER: AgentCaller = { kind: 'caller', view: SCOPE, pane: KEY, session: must(parseSessionId('eval-session')), scope: SCOPE, key: KEY, sessionCheck: 'matched' };

const callers: AgentCallers = { resolve: () => CALLER };

const readOnly: Proposals = {
    submit: (): Promise<Submitted> => Promise.resolve({ kind: 'refused', reason: 'no-session' }),
    of: () => [],
    decidedSince: () => [],
};

export class FactsLedger implements AgentLedger {
    private readonly facts: readonly Fact[];

    constructor(facts: readonly Fact[]) {
        this.facts = facts;
    }

    factsOf(): CallerFacts | Unknown {
        return this.shown();
    }

    shortIdOf(caller: AgentCaller, fact: Fact['id']): Text {
        return idsOfCaller(this.shown()).of(fact);
    }

    factOf(caller: AgentCaller, shortId: Text): Fact | null {
        const id = idsOfCaller(this.shown()).find(shortId);
        return this.facts.find((fact) => fact.id === id) ?? null;
    }

    private shown(): CallerFacts {
        return { open: this.facts.filter((fact) => fact.state === 'open'), closed: this.facts.filter((fact) => fact.state === 'closed') };
    }
}

export const toolsOver = (facts: readonly Fact[]): AgentTools => new AgentTools({ callers, ledger: new FactsLedger(facts), proposals: readOnly });
