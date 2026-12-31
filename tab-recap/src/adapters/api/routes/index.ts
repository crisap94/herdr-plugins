import { ROUTES, type Feature } from '#src/wire/api/index.ts';
import { agentRoutes } from './agent.ts';
import { columnsRoutes } from './columns.ts';
import { compactionsRoutes } from './compactions.ts';
import { daemonRoutes } from './daemon.ts';
import { eventsRoutes } from './events.ts';
import { handoffsRoutes } from './handoffs.ts';
import { healthRoutes } from './health.ts';
import { hostsRoutes } from './hosts.ts';
import { leaseRoutes } from './lease.ts';
import { needsRoutes } from './needs.ts';
import { settingsRoutes } from './settings.ts';
import { tabsRoutes } from './tabs.ts';
import type { GroupRoutes } from './types.ts';

export const ROUTE_GROUPS: readonly GroupRoutes[] = [
    healthRoutes,
    daemonRoutes,
    hostsRoutes,
    tabsRoutes,
    leaseRoutes,
    columnsRoutes,
    needsRoutes,
    compactionsRoutes,
    handoffsRoutes,
    settingsRoutes,
    eventsRoutes,
    agentRoutes,
];

export function servedFeatures(groups: readonly GroupRoutes[]): readonly Feature[] {
    const served: Feature[] = [];
    for (const each of groups) {
        if (each.group === 'health') { continue; }
        const rows = ROUTES.filter((row) => row.feature === each.group);
        if (rows.length > 0 && rows.every((row) => each.handlers[row.id] !== undefined)) {
            served.push(each.group);
        }
    }
    return served;
}
