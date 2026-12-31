import { must, parseText, textOf, type Text } from '@stateforge-labs/session-ledger';
import { parseAgentRequest } from '#src/recap/application/agent-request.ts';
import type { AgentResponse } from '#src/wire/agent/contract.ts';
import { fail, json } from '../middleware/errors.ts';
import type { GroupRoutes, RouteAnswer, RouteHandler } from './types.ts';

const refusal = (text: Text): RouteAnswer =>
    json(200, must(parseText(JSON.stringify({ kind: 'result', text, isError: true } satisfies AgentResponse))));

const mcp: RouteHandler = async (request, context): Promise<RouteAnswer> => {
    const route = context.agentTools ?? null;
    if (route === null || request.listener !== 'socket') {
        return fail('not-found');
    }
    try {
        const decoded = parseAgentRequest(JSON.parse(request.body));
        if (decoded.kind === 'undecodable') {
            return refusal(textOf('tab-recap could not understand that request.'));
        }
        return json(200, must(parseText(JSON.stringify(await route.handle(decoded.request)))));
    } catch {
        return refusal(textOf('tab-recap could not understand that request.'));
    }
};

export const agentRoutes: GroupRoutes = {
    group: 'agent',
    handlers: { 'agent.mcp': mcp },
};
