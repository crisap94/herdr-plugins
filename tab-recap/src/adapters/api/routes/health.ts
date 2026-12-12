import { must, parseText } from '@stateforge-labs/session-ledger';
import type { Pid } from '#src/recap/domain/pid.ts';
import { SYSTEM_PID } from '../discovery.ts';
import { API_VERSION } from '../constants.ts';
import type { Handler } from '../call.ts';
import { sendJson } from '../reply.ts';
import type { GroupRoutes } from './types.ts';

const healthOf = (self: Pid): Handler => (call, context) => {
    sendJson(call.response, 200, must(parseText(JSON.stringify({ ok: true, version: API_VERSION, pid: self, startedAt: call.startedAt, seq: context.bus.current() }))));
};

export const healthRoutesFor = (self: Pid): GroupRoutes => ({
    group: 'health',
    handlers: {},
    legacy: [{ pattern: /^\/v1\/health$/u, handlers: { GET: healthOf(self) } }],
});

export const healthRoutes: GroupRoutes = healthRoutesFor(SYSTEM_PID);
