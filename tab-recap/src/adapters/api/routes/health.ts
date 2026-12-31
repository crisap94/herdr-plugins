import { instant, must, parseText, textOf } from '@stateforge-labs/session-ledger';
import { SYSTEM_PID } from '../discovery.ts';
import { API_VERSION } from '../constants.ts';
import { json } from '../middleware/errors.ts';
import type { GroupRoutes, RouteHandler } from './types.ts';

const NO_PLUGIN = must(parseText(''));

const health: RouteHandler = (_request, context) => {
    const identity = context.identity;
    return Promise.resolve(json(200, textOf(JSON.stringify({
        isOk: true,
        version: API_VERSION,
        plugin: identity?.plugin ?? NO_PLUGIN,
        pid: identity?.pid ?? SYSTEM_PID,
        startedAt: identity?.startedAt() ?? instant(0),
        seq: context.bus.current(),
        features: identity?.features ?? [],
        ...(context.outbox === undefined ? {} : { outbox: context.outbox() }),
    }))));
};

export const healthRoutes: GroupRoutes = { group: 'health', handlers: { health } };
