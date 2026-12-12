import { NO } from '#src/recap/domain/gui-tab-parts.ts';
import { sendEmpty, sendFailure } from '../reply.ts';
import { withTab } from '../tab.ts';
import type { GroupRoutes } from './types.ts';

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

export const leaseRoutes: GroupRoutes = {
    group: 'lease',
    handlers: {},
    legacy: [{ pattern: /^\/v1\/tabs\/([^/]+)\/open$/u, handlers: { PUT: lend, DELETE: release } }],
};
