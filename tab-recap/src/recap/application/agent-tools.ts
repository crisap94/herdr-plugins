import { duration, isUnknown, parseText, textOf, type Text } from '@stateforge-labs/session-ledger';
import type { AgentSkills } from '#src/ports/agent-skills.ts';
import type { AgentCaller, AgentCallers, AgentLedger, CallerFacts, CallerRefusal, Proposals, Submitted } from '#src/ports/agent-tools.ts';
import type { ShortIds } from '#src/recap/domain/short-ids.ts';
import { AGENT_LIMITS, AGENT_TOOL_NAMES, type AgentCallerClaim, type AgentRequest, type AgentResponse, type AgentToolName } from '#src/wire/agent/contract.ts';
import { NO } from '#src/recap/domain/gui-tab-parts.ts';
import { isSkillMethod, skillRpc, type SkillAccess } from './agent-skill-rpc.ts';
import { openAnswer, searchAnswer } from './agent-answers.ts';
import { idsOfCaller } from './agent-ids.ts';
import { addDraftOf, closeDraftOf, decidedText, pendingText, proposalsText, refusalText, type Drafted } from './agent-proposal-tools.ts';
import type { ToolArgs } from './agent-request.ts';
import { AGENT_TOOL_DEFINITIONS } from './agent-tool-schemas.ts';

export interface AgentToolDeps {
    readonly callers: AgentCallers;
    readonly ledger: AgentLedger;
    readonly proposals: Proposals;
    readonly skills?: AgentSkills;
}

export const CALLER_REFUSALS: Readonly<Record<CallerRefusal, string>> = {
    'no-pane': 'tab-recap cannot tell which conversation this is: Claude Code sent no session id and no pane id.',
    'not-a-lane': 'tab-recap follows no Claude Code lane that runs this conversation, so it has no notes for it.',
    'not-followed': 'tab-recap does not follow a conversation in this pane yet. Try again after the next turn.',
    'session-mismatch': 'This is not the conversation that runs in its pane (for example a Claude Code started inside another one), so tab-recap does not answer.',
    'no-session': 'tab-recap cannot check which conversation you are in, so it answers reads only and takes no proposal.',
};

const INTERNAL_ERROR = -32603;

const UNREADABLE = textOf('tab-recap could not read its notes just now. Try again in a moment.');

const answer = (text: Text): AgentResponse => ({ kind: 'result', text, isError: false });

const failure = (text: Text): AgentResponse => ({ kind: 'result', text, isError: true });

const toolOf = (name: Text): AgentToolName | null => AGENT_TOOL_NAMES.find((each) => each === name) ?? null;

export class AgentTools {
    private readonly deps: AgentToolDeps;

    constructor(deps: AgentToolDeps) {
        this.deps = deps;
    }

    async handle(request: AgentRequest): Promise<AgentResponse> {
        if (request.kind === 'list') {
            return { kind: 'tools', tools: AGENT_TOOL_NAMES.map((name) => AGENT_TOOL_DEFINITIONS[name]) };
        }
        if (request.kind === 'rpc') {
            return this.rpc(request.caller, textOf(request.method), request.params);
        }
        const named = parseText(request.tool);
        const tool = named.kind === 'ok' ? toolOf(named.value) : null;
        if (tool === null) {
            return failure(textOf(`tab-recap has no tool called ${request.tool}.`));
        }
        const caller = this.deps.callers.resolve(request.caller);
        if (caller.kind === 'refused') {
            return failure(textOf(CALLER_REFUSALS[caller.reason]));
        }
        if (caller.kind === 'unknown') {
            return failure(UNREADABLE);
        }
        try {
            return await this.run(tool, caller, request.args);
        } catch {
            return failure(UNREADABLE);
        }
    }

    private rpc(claim: AgentCallerClaim, method: Text, params: ToolArgs): AgentResponse {
        const skills = this.deps.skills?.served() ?? [];
        if (isSkillMethod(method) === NO) {
            return { kind: 'rpc', ...skillRpc(method, params, skills, 'refused') };
        }
        const caller = this.deps.callers.resolve(claim);
        if (caller.kind === 'unknown') {
            return { kind: 'rpc', ok: false, code: INTERNAL_ERROR, message: UNREADABLE };
        }
        const access: SkillAccess = caller.kind === 'caller' ? 'served' : 'refused';
        return { kind: 'rpc', ...skillRpc(method, params, skills, access) };
    }

    private async run(tool: AgentToolName, caller: AgentCaller, args: ToolArgs): Promise<AgentResponse> {
        switch (tool) {
            case 'recap_open':
                return this.read(caller, (facts, ids) => openAnswer(facts, ids));
            case 'recap_search':
                return this.read(caller, (facts, ids) => searchAnswer(facts, ids, textOf(typeof args['query'] === 'string' ? args['query'] : '')));
            case 'recap_propose_close':
                return this.proposeClose(caller, closeDraftOf(args));
            case 'recap_propose_add':
                return this.propose(caller, addDraftOf(args));
            case 'recap_proposals':
                return answer(proposalsText(this.deps.proposals.of(caller)));
            default: {
                const exhaustive: never = tool;
                return exhaustive;
            }
        }
    }

    private read(caller: AgentCaller, render: (facts: CallerFacts, ids: ShortIds) => Text): AgentResponse {
        const facts = this.deps.ledger.factsOf(caller);
        return isUnknown(facts) ? failure(UNREADABLE) : answer(render(facts, idsOfCaller(facts)));
    }

    private async proposeClose(caller: AgentCaller, drafted: Drafted): Promise<AgentResponse> {
        if (drafted.kind === 'draft' && drafted.draft.kind === 'close' && caller.sessionCheck === 'matched' && this.deps.ledger.factOf(caller, drafted.draft.fact) === null) {
            return failure(refusalText('unknown-fact'));
        }
        return this.propose(caller, drafted);
    }

    private async propose(caller: AgentCaller, drafted: Drafted): Promise<AgentResponse> {
        if (caller.sessionCheck === 'absent') {
            return failure(refusalText('no-session'));
        }
        if (drafted.kind === 'invalid') {
            return failure(drafted.text);
        }
        return submittedResponse(await this.deps.proposals.submit(caller, drafted.draft, duration(AGENT_LIMITS.verdictWaitMs)));
    }
}

function submittedResponse(submitted: Submitted): AgentResponse {
    switch (submitted.kind) {
        case 'decided':
            return answer(decidedText(submitted.record));
        case 'pending':
            return answer(pendingText(submitted.record));
        case 'refused':
            return failure(refusalText(submitted.reason));
        case 'unknown':
            return failure(UNREADABLE);
        default: {
            const exhaustive: never = submitted;
            return exhaustive;
        }
    }
}
