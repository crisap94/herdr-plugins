import { must, parseText } from '@stateforge-labs/session-ledger';
import type { Pid } from '#src/recap/domain/pid.ts';
import { SYSTEM_PID } from './discovery.ts';
import type { ApiCall, ApiContext } from './call.ts';
import { sendFailure } from './reply.ts';
import { groupsFor, ROUTE_GROUPS } from './routes/index.ts';
import { isVerb, type GroupRoutes, type LegacyRoute } from './routes/types.ts';

const legacyOf = (groups: readonly GroupRoutes[]): readonly LegacyRoute[] => groups.flatMap((each) => each.legacy);

export const ROUTES: readonly LegacyRoute[] = legacyOf(ROUTE_GROUPS);

const servedBy = (context: ApiContext, self: Pid): readonly GroupRoutes[] => {
    const groups = self === SYSTEM_PID ? ROUTE_GROUPS : groupsFor(self);
    const only = context.groups;
    return only === undefined ? groups : groups.filter((each) => only.includes(each.group));
};

export async function dispatch(call: ApiCall, context: ApiContext, self: Pid = SYSTEM_PID): Promise<void> {
    for (const route of legacyOf(servedBy(context, self))) {
        const found = route.pattern.exec(call.url.pathname);
        if (found === null) { continue; }
        const verb = call.request.method;
        const handler = isVerb(verb) ? route.handlers[verb] : undefined;
        if (handler === undefined) {
            sendFailure(call.response, 405, 'method-not-allowed');
            return;
        }
        await handler(call, context, found.slice(1).map((each) => must(parseText(each))));
        return;
    }
    sendFailure(call.response, 404, 'not-found');
}
