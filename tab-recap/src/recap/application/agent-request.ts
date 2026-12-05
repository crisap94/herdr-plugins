import { type AgentCallerClaim, type AgentRequest as WireRequest } from '#src/wire/agent/contract.ts';

export type AgentRequest = WireRequest;

export interface ToolArgs {
    readonly [name: string]: unknown;
}

const isFields = (raw: unknown): raw is ToolArgs => typeof raw === 'object' && raw !== null && !Array.isArray(raw);

type Sent = string | null | undefined;

const isSent = (raw: unknown): raw is Sent => raw === null || raw === undefined || typeof raw === 'string';

const claimOf = (raw: ToolArgs): AgentCallerClaim | null => {
    const { harness, pane, session } = raw;
    return typeof harness === 'string' && isSent(pane) && isSent(session) ? { harness, pane: pane ?? null, session: session ?? null } : null;
};

export interface Decoded {
    readonly kind: 'decoded';
    readonly request: AgentRequest;
}

export interface Undecodable {
    readonly kind: 'undecodable';
}

const UNDECODABLE: Undecodable = { kind: 'undecodable' };

const decoded = (request: AgentRequest): Decoded => ({ kind: 'decoded', request });

const rpcOf = (raw: ToolArgs, caller: AgentCallerClaim): Decoded | Undecodable => {
    const method = raw['method'];
    const params = raw['params'] ?? {};
    return typeof method === 'string' && isFields(params) ? decoded({ kind: 'rpc', caller, method, params }) : UNDECODABLE;
};

const callOf = (raw: ToolArgs, caller: AgentCallerClaim): Decoded | Undecodable => {
    const args = raw['args'] ?? {};
    const tool = raw['tool'];
    return typeof tool === 'string' && isFields(args) ? decoded({ kind: 'call', caller, tool, args }) : UNDECODABLE;
};

export function parseAgentRequest(raw: unknown): Decoded | Undecodable {
    const caller = isFields(raw) && isFields(raw['caller']) ? claimOf(raw['caller']) : null;
    if (!isFields(raw) || caller === null) {
        return UNDECODABLE;
    }
    switch (raw['kind']) {
        case 'list':
            return decoded({ kind: 'list', caller });
        case 'call':
            return callOf(raw, caller);
        case 'rpc':
            return rpcOf(raw, caller);
        default:
            return UNDECODABLE;
    }
}
