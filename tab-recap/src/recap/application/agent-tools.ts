import { countOf, duration, isUnknown, parseText, textOf, type Count, type Text } from '@stateforge-labs/session-ledger';
import type { AgentSkills } from '#src/ports/agent-skills.ts';
import type { AgentCaller, AgentCallers, AgentLedger, CallerFacts, CallerRefusal, Proposals, Submitted } from '#src/ports/agent-tools.ts';
import type { ShortIds } from '#src/recap/domain/short-ids.ts';
import { ALL_AGENT_TOOL_NAMES, AGENT_LIMITS, AGENT_TOOL_NAMES, MEMORY_TOOL_NAMES, type AgentRequest, type AgentResponse, type AnyAgentToolName, type MemoryToolName } from '#src/wire/agent/contract.ts';
import type { MemoryToolsPort } from '#src/ports/memory-tools.ts';
import { skillRpc } from './agent-skill-rpc.ts';
import { openAnswer, searchAnswer } from './agent-answers.ts';
import { idsOfCaller } from './agent-ids.ts';
import { addDraftOf, closeDraftOf, decidedText, pendingText, proposalsText, refusalText, type Drafted } from './agent-proposal-tools.ts';
import type { ToolArgs } from './agent-request.ts';
import { AGENT_TOOL_DEFINITIONS, MEMORY_TOOL_DEFINITIONS } from './agent-tool-schemas.ts';

export interface AgentToolDeps {
    readonly callers: AgentCallers;
    readonly ledger: AgentLedger;
    readonly proposals: Proposals;
    readonly skills?: AgentSkills;
    readonly memory?: MemoryToolsPort;
}

export const CALLER_REFUSALS: Readonly<Record<CallerRefusal, string>> = {
    'no-pane': 'tab-recap cannot tell which conversation this is: the agent sent no session id and no pane id.',
    'not-a-lane': 'tab-recap follows no lane that runs this conversation, so it has no notes for it.',
    'not-followed': 'tab-recap does not follow a conversation in this pane yet. Try again after the next turn.',
    'session-mismatch': 'This is not the conversation that runs in its pane (for example a nested agent started inside another one), so tab-recap does not answer.',
    'no-session': 'tab-recap cannot check which conversation you are in, so it answers reads only and takes no proposal.',
};

const UNREADABLE = textOf('tab-recap could not read its notes just now. Try again in a moment.');

const answer = (text: Text): AgentResponse => ({ kind: 'result', text, isError: false });

const failure = (text: Text): AgentResponse => ({ kind: 'result', text, isError: true });

const toolOf = (name: Text): AnyAgentToolName | null => ALL_AGENT_TOOL_NAMES.find((each) => each === name) ?? null;

const isMemoryTool = (name: AnyAgentToolName): name is MemoryToolName => MEMORY_TOOL_NAMES.some((each) => each === name);

const MEMORY_DISABLED = textOf('Memory tools are turned off.');

const parseStringList = (args: ToolArgs, key: Text): readonly Text[] | undefined => {
    const value = args[key];
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').map(textOf) : undefined;
};

const parsePositiveBudget = (args: ToolArgs, key: Text): Count | undefined => {
    const value = args[key];
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? countOf(value) : undefined;
};

const parseTrimmedArg = (args: ToolArgs, key: Text): Text | undefined => {
    const value = args[key];
    const trimmed = typeof value === 'string' ? value.trim() : '';
    return trimmed === '' ? undefined : textOf(trimmed);
};

const deniedBankText = (memory: MemoryToolsPort, requested: readonly Text[]): Text | null => {
    if (memory.allowedBanks === undefined || requested.length === 0) {
        return null;
    }
    const allowed = new Set(memory.allowedBanks());
    const denied = requested.filter((bank) => !allowed.has(bank));
    return denied.length === 0 ? null : textOf(`Memory bank is not allowed: ${denied.join(', ')}.`);
};

export class AgentTools {
    private readonly deps: AgentToolDeps;

    constructor(deps: AgentToolDeps) {
        this.deps = deps;
    }

    async handle(request: AgentRequest): Promise<AgentResponse> {
        if (request.kind === 'list') {
            const base = AGENT_TOOL_NAMES.map((name) => AGENT_TOOL_DEFINITIONS[name]);
            const extra = this.deps.memory?.enabled() === 'on' ? MEMORY_TOOL_NAMES.map((name) => MEMORY_TOOL_DEFINITIONS[name]) : [];
            return { kind: 'tools', tools: [...base, ...extra] };
        }
        if (request.kind === 'rpc') {
            return this.rpc(textOf(request.method), request.params);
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

    private rpc(method: Text, params: ToolArgs): AgentResponse {
        return { kind: 'rpc', ...skillRpc(method, params, this.deps.skills?.served() ?? []) };
    }

    private async run(tool: AnyAgentToolName, caller: AgentCaller, args: ToolArgs): Promise<AgentResponse> {
        if (isMemoryTool(tool)) {
            return this.runMemory(tool, args);
        }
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

    private async callMemory(memory: MemoryToolsPort, tool: MemoryToolName, query: Text, args: ToolArgs): Promise<AgentResponse> {
        if (tool === 'memory_reflect') {
            const bank = parseTrimmedArg(args, textOf('bank'));
            const denied = deniedBankText(memory, bank === undefined ? [] : [bank]);
            return denied === null ? answer(await memory.reflect(query, bank === undefined ? {} : { bank })) : failure(denied);
        }
        const banks = parseStringList(args, textOf('banks'));
        const denied = deniedBankText(memory, banks ?? []);
        if (denied !== null) {
            return failure(denied);
        }
        const tags = parseStringList(args, textOf('tags'));
        const budget = parsePositiveBudget(args, textOf('budget'));
        return answer(await memory.recall(query, {
            ...(banks === undefined ? {} : { banks }),
            ...(tags === undefined ? {} : { tags }),
            ...(budget === undefined ? {} : { budget }),
        }));
    }

    private async runMemory(tool: MemoryToolName, args: ToolArgs): Promise<AgentResponse> {
        const memory = this.deps.memory;
        if (memory === undefined || memory.enabled() !== 'on') {
            return failure(MEMORY_DISABLED);
        }
        const query = parseTrimmedArg(args, textOf('query'));
        return query === undefined ? failure(textOf('query is required.')) : this.callMemory(memory, tool, query, args);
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
