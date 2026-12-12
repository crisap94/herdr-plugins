import { textOf } from '@stateforge-labs/session-ledger';
import { NO } from '#src/recap/domain/gui-tab-parts.ts';
import { sendEmpty, sendFailure } from '../reply.ts';
import { withTab } from '../tab.ts';
import { LEASE_MS } from '../../desktop/constants.ts';
import { fail, json } from '../middleware/errors.ts';
import { publishedTab } from '../middleware/path.ts';
import type { GroupRoutes, RouteHandler } from './types.ts';

const lend = withTab((tab, call, context) => {
    if (context.leases.renew(tab) === NO) {
        sendFailure(call.response, 429, 'too-many-leases');
        return;
    }
    sendEmpty(call.response, 204);
});

const release = withTab((tab, call, context) => {
    context.leases.drop(tab);
    sendEmpty(call.response, 204);
});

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

export const leaseRoutes: GroupRoutes = {
    group: 'lease',
    handlers: { 'lease.hold': hold, 'lease.end': end },
    legacy: [{ pattern: /^\/v1\/tabs\/([^/]+)\/open$/u, handlers: { PUT: lend, DELETE: release } }],
};
