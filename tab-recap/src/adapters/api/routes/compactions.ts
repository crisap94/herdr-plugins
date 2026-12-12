import { compactHandler, compactStartHandler } from '../actions.ts';
import type { GroupRoutes } from './types.ts';

export const compactionsRoutes: GroupRoutes = {
    group: 'compactions',
    handlers: {},
    legacy: [
        { pattern: /^\/v1\/tabs\/([^/]+)\/compact$/u, handlers: { POST: compactStartHandler } },
        { pattern: /^\/v1\/tabs\/([^/]+)\/compact-message$/u, handlers: { GET: compactHandler } },
    ],
};
