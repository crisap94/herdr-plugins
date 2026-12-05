import { factIdOf, isUnknown, judge, LEDGER_GATES, textOf, type AddOp, type Fact, type FactId, type Instant, type LegacyStories as Stories, type Operation, type TaskGround, type Text } from '@stateforge-labs/session-ledger';
import type { CallerFacts, ProposalCloseWhy } from '#src/ports/agent-tools.ts';
import type { LedgerAdditions, ProposalRow } from '#src/ports/proposal-rows.ts';
import { payloadOf, type AddChange, type Payload } from './proposal-payload.ts';
import { shownOf } from './proposal-facts.ts';

export interface ApplyDeps {
    readonly stories: Pick<Stories, 'keep'>;
    readonly additions: LedgerAdditions;
    readonly now: () => Instant;
    readonly language: () => Text;
}

export type Applying = { readonly kind: 'applied'; readonly fact: FactId } | { readonly kind: 'refused'; readonly reason: Text };

const GATES = LEDGER_GATES.filter((gate) => gate.id !== 'G11');

const refused = (reason: Text): Applying => ({ kind: 'refused', reason });

function operationOf(payload: Payload, target: Text): Operation {
    return payload.kind === 'close'
        ? { op: 'close', id: factIdOf(target), why: payload.why }
        : { op: 'add', section: payload.section, text: payload.text, why: payload.why, ref: null, at: null, agent: null };
}

function groundOf(row: ProposalRow, facts: CallerFacts, deps: ApplyDeps): TaskGround {
    const shown = new Map(shownOf(facts).filter((each) => each.fact.task.key === row.task).map((each) => [each.short, each.fact] as const));
    return { key: row.task, scope: textOf(row.scope), shown, open: facts.open.filter((fact) => fact.task.key === row.task), closedLately: facts.closed.filter((fact) => fact.task.key === row.task), source: textOf(''), language: deps.language(), agents: [] };
}

function closed(deps: ApplyDeps, fact: Fact, why: ProposalCloseWhy): Applying {
    const applied = deps.stories.keep({ task: fact.task, at: deps.now(), language: textOf(fact.language) }, { story: null, merges: [{ op: 'close', id: fact.id, why }] });
    const turned = applied.refused[0];
    if (turned !== undefined) {
        return refused(textOf(turned.reason === 'closed' ? 'the fact was closed in the meantime' : `the ledger refused the close: ${turned.reason}`));
    }
    return { kind: 'applied', fact: fact.id };
}

function added(deps: ApplyDeps, row: ProposalRow, payload: AddChange): Applying {
    const op: AddOp = { op: 'add', section: payload.section, text: payload.text, why: payload.why, ref: null, at: null, agent: null };
    const applied = deps.additions.add({ scope: row.scope, key: row.task }, deps.now(), deps.language(), op);
    if (isUnknown(applied)) {
        return refused(textOf('the ledger could not take the fact now'));
    }
    const fact = applied.changed.find((each) => each.text === op.text && each.section === op.section);
    return fact === undefined ? refused(textOf(`the ledger refused the add: ${applied.refused[0]?.reason ?? 'no change'}`)) : { kind: 'applied', fact: fact.id };
}

function gatesRefusal(row: ProposalRow, facts: CallerFacts, deps: ApplyDeps, op: Operation): Text | null {
    const judged = judge(GATES, [op], groundOf(row, facts, deps), deps.now());
    const finding = judged.refused[0];
    if (finding !== undefined) {
        return textOf(`the ledger gates refused it: ${finding.reason}`);
    }
    return judged.kept.length === 0 ? textOf('the ledger gates refused the change') : null;
}

function targetOf(row: ProposalRow, facts: CallerFacts): Text | null {
    return shownOf(facts).find((each) => each.fact.id === row.fact)?.short ?? null;
}

export function applyProposal(deps: ApplyDeps, row: ProposalRow, facts: CallerFacts): Applying {
    const payload = payloadOf(row.payload);
    const target = targetOf(row, facts);
    if (payload === null || (payload.kind === 'close' && target === null)) {
        return refused(textOf('the fact of the proposal is no longer in the ledger'));
    }
    const turned = gatesRefusal(row, facts, deps, operationOf(payload, target ?? textOf('')));
    if (turned !== null) {
        return { kind: 'refused', reason: turned };
    }
    const fact = shownOf(facts).find((each) => each.fact.id === row.fact)?.fact;
    if (payload.kind === 'add') {
        return added(deps, row, payload);
    }
    return fact === undefined ? refused(textOf('the fact of the proposal is no longer in the ledger')) : closed(deps, fact, payload.why);
}
