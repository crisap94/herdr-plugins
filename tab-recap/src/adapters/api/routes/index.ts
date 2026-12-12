import { ROUTES, type Feature } from '#src/wire/api/index.ts';
import type { Pid } from '#src/recap/domain/pid.ts';
import { SYSTEM_PID } from '../discovery.ts';
import { columnsRoutes } from './columns.ts';
import { compactionsRoutes } from './compactions.ts';
import { daemonRoutes } from './daemon.ts';
import { eventsRoutes } from './events.ts';
import { handoffsRoutes } from './handoffs.ts';
import { healthRoutesFor } from './health.ts';
import { hostsRoutes } from './hosts.ts';
import { leaseRoutes } from './lease.ts';
import { needsRoutes } from './needs.ts';
import { settingsRoutes } from './settings.ts';
import { tabsRoutes } from './tabs.ts';
import type { GroupRoutes } from './types.ts';

export const groupsFor = (self: Pid): readonly GroupRoutes[] => [
    healthRoutesFor(self),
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
];

export const ROUTE_GROUPS: readonly GroupRoutes[] = groupsFor(SYSTEM_PID);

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
