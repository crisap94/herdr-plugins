import { AGENT_LIMITS, type AgentToolDefinition, type AgentToolName, type MemoryToolName } from '#src/wire/agent/contract.ts';

const ARGUMENT = { type: 'string', maxLength: AGENT_LIMITS.argumentChars, description: 'Why tab-recap should accept this: what you did or saw, in a few sentences.' };

const REPLY_TO = { type: 'string', description: 'The id of an earlier proposal of yours (like #p1a2b3) that this one answers, after it was rejected or asked a question.' };

export const AGENT_TOOL_DEFINITIONS: Readonly<Record<AgentToolName, AgentToolDefinition>> = {
    recap_open: {
        name: 'recap_open',
        description: 'Show the notes tab-recap keeps for this conversation that are still open: goal, what you are doing now, open questions, decisions with their reasons, next steps, links and rules, then what is done. Each note starts with a short id like #a1b2c3.',
        inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
    },
    recap_search: {
        name: 'recap_search',
        description: 'Look up notes of this conversation by words, open and closed, with the reason of a decision and why a closed note was closed. Use it to find what was decided or settled earlier.',
        inputSchema: { type: 'object', properties: { query: { type: 'string', maxLength: 200, description: 'One or more words to look for.' } }, required: ['query'], additionalProperties: false },
    },
    recap_propose_close: {
        name: 'recap_propose_close',
        description: 'Ask tab-recap to close one open note that is settled. You never close it yourself: tab-recap reviews your proposal against its notes and the last turns, then answers accepted, rejected or asked, with a reason. It can wait a few seconds for the answer.',
        inputSchema: {
            type: 'object',
            properties: {
                fact: { type: 'string', description: 'The short id of the open note, like #a1b2c3, from recap_open or recap_search.' },
                why: { type: 'string', enum: ['done', 'answered', 'wrong', 'superseded'], description: 'done: the work is finished. answered: the question got its answer. wrong: the note is not true. superseded: a newer note replaces it.' },
                argument: ARGUMENT,
                reply_to: REPLY_TO,
            },
            required: ['fact', 'why', 'argument'],
            additionalProperties: false,
        },
    },
    recap_propose_add: {
        name: 'recap_propose_add',
        description: 'Ask tab-recap to add a note it is missing. A decision needs its reason in why. You never write the note yourself: tab-recap reviews your proposal and answers accepted, rejected or asked, with a reason. It cannot add the goal.',
        inputSchema: {
            type: 'object',
            properties: {
                section: { type: 'string', enum: ['needs', 'decisions', 'next', 'now', 'links', 'done'], description: 'Where the note belongs.' },
                text: { type: 'string', maxLength: AGENT_LIMITS.argumentChars, description: 'The note, in one or two plain sentences.' },
                why: { type: 'string', maxLength: AGENT_LIMITS.argumentChars, description: 'The reason of a decision. Required for decisions.' },
                argument: ARGUMENT,
                reply_to: REPLY_TO,
            },
            required: ['section', 'text', 'argument'],
            additionalProperties: false,
        },
    },
    recap_proposals: {
        name: 'recap_proposals',
        description: 'List your proposals of this conversation with their answers: pending, accepted, rejected or asked, with the reason.',
        inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
    },
};

export const MEMORY_TOOL_DEFINITIONS: Readonly<Record<MemoryToolName, AgentToolDefinition>> = {
    memory_recall: {
        name: 'memory_recall',
        description: 'Search long-lived memories across allowed memory banks by query. Returned entries carry source metadata and may be stale; they are never evidence by themselves for a new fact.',
        inputSchema: {
            type: 'object',
            properties: {
                query: { type: 'string', maxLength: 400, description: 'What to search for in memory.' },
                banks: { type: 'array', items: { type: 'string' }, description: 'Optional bank ids to restrict the search.' },
                tags: { type: 'array', items: { type: 'string' }, description: 'Optional tag filters.' },
                budget: { type: 'number', minimum: 1, description: 'Optional token budget.' },
            },
            required: ['query'],
            additionalProperties: false,
        },
    },
    memory_reflect: {
        name: 'memory_reflect',
        description: 'Ask a single memory bank to synthesize relevant stored memories for a question. Returned text carries source metadata and may be stale.',
        inputSchema: {
            type: 'object',
            properties: {
                query: { type: 'string', maxLength: 400, description: 'Question to reflect on.' },
                bank: { type: 'string', description: 'Optional bank id; defaults to the personal bank.' },
            },
            required: ['query'],
            additionalProperties: false,
        },
    },
};
