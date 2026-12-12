import { textOf } from '@stateforge-labs/session-ledger';
import { NO } from '#src/recap/domain/gui-tab-parts.ts';
import { LEASE_MS } from '../../desktop/constants.ts';
import { fail, json } from '../middleware/errors.ts';
import { publishedTab } from '../middleware/path.ts';
import type { GroupRoutes, RouteHandler } from './types.ts';

const hold: RouteHandler = (request, context) => {
    const found = publishedTab(request, context.dir);
    if (found.kind === 'refused') { return Promise.resolve(found.answer); }
    if (context.leases.renew(found.tab) === NO) { return Promise.resolve(fail('too-many-leases')); }
    return Promise.resolve(json(200, textOf(JSON.stringify({ tab: found.tab, expiresAt: context.now() + LEASE_MS }))));
};

const end: RouteHandler = (request, context) => {
    const found = publishedTab(request, context.dir);
    if (found.kind === 'refused') { return Promise.resolve(found.answer); }
    context.leases.drop(found.tab);
    return Promise.resolve({ kind: 'empty' });
};

export const leaseRoutes: GroupRoutes = { group: 'lease', handlers: { 'lease.hold': hold, 'lease.end': end } };
