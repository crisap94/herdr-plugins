import { CLOSED_SHOWN_MS, instant, isUnknown, textOf, type Fact, type Instant, type Text, type Unknown } from '@stateforge-labs/session-ledger';
import { knownOr, type GuardedLedger, type GuardedRecapRecords } from '#src/ports/guarded-reads.ts';
import type { AgentCaller, CallerFacts } from '#src/ports/agent-tools.ts';
import type { CallerSource } from '#src/ports/proposal-rows.ts';

export interface CallerSourceDeps {
    readonly records: Pick<GuardedRecapRecords, 'readRecap'>;
    readonly ledger: Pick<GuardedLedger, 'allOf'>;
    readonly now: () => Instant;
}

export class StoreCallerSource implements CallerSource {
    private readonly deps: CallerSourceDeps;

    constructor(deps: CallerSourceDeps) {
        this.deps = deps;
    }

    tasksOf(caller: AgentCaller): readonly Text[] | null {
        const recap = knownOr(this.deps.records.readRecap(caller.scope), null);
        return recap === null ? null : recap.tasks.filter((task) => task.sessions.includes(caller.key)).map((task) => textOf(task.id));
    }

    nameOf(caller: AgentCaller, task: Text): Text {
        const recap = knownOr(this.deps.records.readRecap(caller.scope), null);
        return textOf(recap?.tasks.find((each) => each.id === task)?.name ?? '');
    }

    factsOf(caller: AgentCaller): CallerFacts | Unknown {
        const since = instant(this.deps.now() - CLOSED_SHOWN_MS);
        const open: Fact[] = [];
        const closed: Fact[] = [];
        for (const key of this.tasksOf(caller) ?? []) {
            const facts = this.deps.ledger.allOf({ scope: caller.scope, key });
            if (isUnknown(facts)) {
                return facts;
            }
            open.push(...facts.filter((fact) => fact.state === 'open'));
            closed.push(...facts.filter((fact) => fact.state === 'closed' && (fact.closedAt ?? 0) >= since));
        }
        return { open, closed };
    }
}
