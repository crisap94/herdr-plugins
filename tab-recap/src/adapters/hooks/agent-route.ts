import { textOf, type Text } from '@stateforge-labs/session-ledger';
import { parseAgentRequest } from '#src/recap/application/agent-request.ts';
import { AGENT_MCP_PATH, type AgentRequest, type AgentResponse } from '#src/wire/agent/contract.ts';
import { HOOK_LIMITS } from '#src/wire/hooks/contract.ts';

export interface AgentRoute {
    handle(request: AgentRequest): Promise<AgentResponse>;
}

const refusal = (text: Text): Response => Response.json({ kind: 'result', text, isError: true } satisfies AgentResponse);

export const isAgentRequest = (request: Request, route: AgentRoute | null): route is AgentRoute => route !== null && request.method === 'POST' && new URL(request.url).pathname === AGENT_MCP_PATH;

export async function agentResponse(request: Request, route: AgentRoute): Promise<Response> {
    try {
        const text = await request.text();
        if (new TextEncoder().encode(text).byteLength > HOOK_LIMITS.bodyBytes) {
            return refusal(textOf('tab-recap got a request that is too large.'));
        }
        const decoded = parseAgentRequest(JSON.parse(text));
        return decoded.kind === 'undecodable' ? refusal(textOf('tab-recap could not understand that request.')) : Response.json(await route.handle(decoded.request));
    } catch {
        return refusal(textOf('tab-recap could not answer that request.'));
    }
}
