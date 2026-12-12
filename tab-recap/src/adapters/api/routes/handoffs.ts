import { handoffHandler } from '../actions.ts';
import type { GroupRoutes } from './types.ts';

export const handoffsRoutes: GroupRoutes = {
    group: 'handoffs',
    handlers: {},
    legacy: [{ pattern: /^\/v1\/tabs\/([^/]+)\/handoff-message$/u, handlers: { GET: handoffHandler } }],
};
