import { countOf, isUnknown, type Instant, type Text, type Unknown } from '@stateforge-labs/session-ledger';
import type { AgentCaller, ProposalCloseWhy, ProposalDraft, ProposalRefusal, ProposalSection } from '#src/ports/agent-tools.ts';
import type { CallerSource, NewProposal, ProposalRow, ProposalRows } from '#src/ports/proposal-rows.ts';
import { argumentOf, budgetFor, chainRound, decisionRefusal, roomFor, roundOf, targetOf, taskOf, type ProposalLimits } from '#src/recap/domain/proposal.ts';
import { factByShort, shortOf } from './proposal-facts.ts';
import { payloadText } from './proposal-payload.ts';
import { proposalByShort } from './proposal-shorts.ts';

export interface PrepareDeps {
    readonly rows: Pick<ProposalRows, 'ofSession'>;
    readonly source: CallerSource;
    readonly limits: ProposalLimits;
    readonly now: () => Instant;
}

export type Prepared =
    | { readonly kind: 'ready'; readonly proposal: NewProposal }
    | { readonly kind: 'protected'; readonly proposal: NewProposal }
    | { readonly kind: 'refused'; readonly reason: ProposalRefusal }
    | Unknown;

const refused = (reason: ProposalRefusal): Prepared => ({ kind: 'refused', reason });

type Base = Omit<NewProposal, 'task' | 'kind' | 'fact' | 'payload'>;

type ParentLookup = ProposalRow | null | 'unknown';

interface CloseDraft {
    readonly kind: 'close';
    readonly fact: Text;
    readonly why: ProposalCloseWhy;
    readonly argument: Text;
    readonly replyTo: Text | null;
}

interface AddDraft {
    readonly kind: 'add';
    readonly section: ProposalSection;
    readonly text: Text;
    readonly why: Text | null;
    readonly argument: Text;
    readonly replyTo: Text | null;
}

function closing(deps: PrepareDeps, caller: AgentCaller, draft: CloseDraft, base: Base): Prepared {
    const facts = deps.source.factsOf(caller);
    if (isUnknown(facts)) {
        return facts;
    }
    const found = factByShort(facts, draft.fact);
    const target = targetOf(found);
    if (target.kind === 'refused') {
        return refused(target.reason);
    }
    const fact = found;
    if (fact === null) {
        return refused('unknown-fact');
    }
    const proposal: NewProposal = { ...base, task: fact.task.key, kind: 'close', fact: fact.id, payload: payloadText({ kind: 'close', fact: shortOf(facts, fact), why: draft.why }) };
    return target.kind === 'protected' ? { kind: 'protected', proposal } : { kind: 'ready', proposal };
}

function adding(deps: PrepareDeps, caller: AgentCaller, draft: AddDraft, base: Base): Prepared {
    const tasks = deps.source.tasksOf(caller);
    const task = taskOf(tasks ?? []);
    if (task.kind === 'refused') {
        return refused(task.reason);
    }
    const missing = decisionRefusal(draft.section, draft.why);
    if (missing !== null) {
        return refused(missing);
    }
    return { kind: 'ready', proposal: { ...base, task: task.key, kind: 'add', fact: null, payload: payloadText({ kind: 'add', section: draft.section, text: draft.text, why: draft.why }) } };
}

function parentOf(rows: readonly ProposalRow[], draft: ProposalDraft): ParentLookup {
    if (draft.replyTo === null) {
        return null;
    }
    return proposalByShort(rows, draft.replyTo) ?? 'unknown';
}

export function prepare(deps: PrepareDeps, caller: AgentCaller, draft: ProposalDraft): Prepared {
    if (deps.source.tasksOf(caller) === null) {
        return refused('no-recap-yet');
    }
    const rows = deps.rows.ofSession(caller.scope, caller.session);
    const parent = parentOf(rows, draft);
    if (parent === 'unknown') {
        return refused('unknown-reply');
    }
    const round = roundOf(parent === null ? null : { chain: chainRound(rows, parent), standing: parent.verdict }, deps.limits);
    if (round.kind === 'refused') {
        return refused(round.reason);
    }
    const full = roomFor(countOf(rows.filter((row) => row.verdict === 'pending').length), deps.limits);
    if (full !== null) {
        return refused(full);
    }
    const spent = budgetFor(rows.map((row) => row.at), deps.now(), deps.limits);
    if (spent !== null) {
        return refused(spent);
    }
    const base: Base = { scope: caller.scope, view: caller.view, session: caller.session, pane: caller.pane, key: caller.key, argument: argumentOf(draft.argument, deps.limits), parent: parent === null ? null : parent.id, round: round.round, at: deps.now() };
    return draft.kind === 'close' ? closing(deps, caller, draft, base) : adding(deps, caller, draft, base);
}
