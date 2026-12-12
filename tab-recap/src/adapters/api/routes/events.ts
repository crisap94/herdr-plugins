import { eventsHandler } from '../events.ts';
import type { GroupRoutes } from './types.ts';

export const eventsRoutes: GroupRoutes = {
    group: 'events',
    handlers: {},
    legacy: [{ pattern: /^\/v1\/events$/u, handlers: { GET: eventsHandler } }],
};
