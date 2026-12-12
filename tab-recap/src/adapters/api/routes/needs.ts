import { answerHandler, replyHandler } from '../actions.ts';
import type { GroupRoutes } from './types.ts';

export const needsRoutes: GroupRoutes = {
    group: 'needs',
    handlers: {},
    legacy: [
        { pattern: /^\/v1\/tabs\/([^/]+)\/needs\/([^/]+)\/answer$/u, handlers: { POST: answerHandler } },
        { pattern: /^\/v1\/tabs\/([^/]+)\/needs\/([^/]+)\/reply$/u, handlers: { POST: replyHandler } },
    ],
};
