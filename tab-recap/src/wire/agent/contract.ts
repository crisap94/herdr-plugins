export const AGENT_MCP_PATH = '/api/v1/agent/mcp/';

export interface AgentCallerClaim {
    readonly harness: string;
    readonly pane: string | null;
    readonly session: string | null;
}

export type AgentRequest =
    | { readonly kind: 'list'; readonly caller: AgentCallerClaim }
    | { readonly kind: 'call'; readonly caller: AgentCallerClaim; readonly tool: string; readonly args: Readonly<Record<string, unknown>> }
    | { readonly kind: 'rpc'; readonly caller: AgentCallerClaim; readonly method: string; readonly params: Readonly<Record<string, unknown>> };

export interface AgentToolDefinition {
    readonly name: string;
    readonly description: string;
    readonly inputSchema: Readonly<Record<string, unknown>>;
}

export type AgentRpcReply =
    | { readonly ok: true; readonly result: Readonly<Record<string, unknown>> }
    | { readonly ok: false; readonly code: number; readonly message: string };

export type AgentResponse =
    | { readonly kind: 'tools'; readonly tools: readonly AgentToolDefinition[] }
    | { readonly kind: 'result'; readonly text: string; readonly isError: boolean }
    | ({ readonly kind: 'rpc' } & AgentRpcReply);

export const AGENT_TOOL_NAMES = ['recap_open', 'recap_search', 'recap_propose_close', 'recap_propose_add', 'recap_proposals'] as const;

export type AgentToolName = (typeof AGENT_TOOL_NAMES)[number];

export const MEMORY_TOOL_NAMES = ['memory_recall', 'memory_reflect'] as const;

export type MemoryToolName = (typeof MEMORY_TOOL_NAMES)[number];

export const ALL_AGENT_TOOL_NAMES = [...AGENT_TOOL_NAMES, ...MEMORY_TOOL_NAMES] as const;

export type AnyAgentToolName = (typeof ALL_AGENT_TOOL_NAMES)[number];

export const AGENT_ENV = { pane: 'HERDR_PANE_ID', session: 'CLAUDE_CODE_SESSION_ID' } as const;

export const AGENT_LIMITS: {
    readonly verdictWaitMs: 45_000;
    readonly relayTimeoutMs: 60_000;
    readonly pendingPerSession: 5;
    readonly roundsPerProposal: 3;
    readonly reviewsPerHour: 20;
    readonly argumentChars: 1_200;
    readonly answerBytes: 9_000;
    readonly shortIdHex: 6;
} = {
    verdictWaitMs: 45_000,
    relayTimeoutMs: 60_000,
    pendingPerSession: 5,
    roundsPerProposal: 3,
    reviewsPerHour: 20,
    argumentChars: 1_200,
    answerBytes: 9_000,
    shortIdHex: 6,
};

export const AGENT_SKILLS = {
    uriScheme: 'skill://',
    entryFile: 'SKILL.md',
    extension: 'io.modelcontextprotocol/skills',
    names: ['working-memory', 'checkpoint', 'catch-up', 'troubleshoot'],
    servedTtlMs: 300_000,
    maxFileBytes: 100_000,
} as const;

export const AGENT_SETTING_KEYS = {
    tools: 'TAB_RECAP_AGENT_TOOLS',
    reviewBy: 'TAB_RECAP_REVIEW_BY',
    reviewModel: 'TAB_RECAP_REVIEW_MODEL',
    reviewEffort: 'TAB_RECAP_REVIEW_EFFORT',
    feed: 'TAB_RECAP_HOOKS_FEED',
    restore: 'TAB_RECAP_HOOKS_RESTORE',
} as const;
