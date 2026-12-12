import { instant, must, parseText, textOf } from '@stateforge-labs/session-ledger';
import type { Pid } from '#src/recap/domain/pid.ts';
import { SYSTEM_PID } from '../discovery.ts';
import { API_VERSION } from '../constants.ts';
import type { Handler } from '../call.ts';
import { json } from '../middleware/errors.ts';
import { sendJson } from '../reply.ts';
import type { GroupRoutes, RouteHandler } from './types.ts';

const NO_PLUGIN = must(parseText(''));

const healthOf = (self: Pid): Handler => (call, context) => {
    sendJson(call.response, 200, must(parseText(JSON.stringify({ ok: true, version: API_VERSION, pid: self, startedAt: call.startedAt, seq: context.bus.current() }))));
};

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
    }))));
};

export const healthRoutesFor = (self: Pid): GroupRoutes => ({
    group: 'health',
    handlers: { health },
    legacy: [{ pattern: /^\/v1\/health$/u, handlers: { GET: healthOf(self) } }],
});

export const healthRoutes: GroupRoutes = healthRoutesFor(SYSTEM_PID);
