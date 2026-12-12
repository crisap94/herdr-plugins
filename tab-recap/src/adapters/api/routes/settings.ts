import { settingsReadHandler, settingsSaveHandler } from '../settings.ts';
import type { GroupRoutes } from './types.ts';

export const settingsRoutes: GroupRoutes = {
    group: 'settings',
    handlers: {},
    legacy: [{ pattern: /^\/v1\/settings$/u, handlers: { GET: settingsReadHandler, PUT: settingsSaveHandler } }],
};
