import { readPaneSession } from './herdr/snapshot-reading.ts';
import { desktopFrontend } from './desktop/frontend.ts';
import type { Fleet } from '#src/ports/fleet.ts';
import type { Frontend } from '#src/ports/frontend.ts';
import type { Store } from './db/database.ts';
import { LateNotifier } from '#src/daemon/host-router.ts';
import { storeHostOf } from '#src/daemon/hosts.ts';
import type { RecapHostName } from '#src/ports/recap-host.ts';

function firstFrontend(tui: () => Fleet, names: readonly RecapHostName[]): Frontend {
    if (storeHostOf(names) === 'desktop') {
        return desktopFrontend();
    }
    return { fleet: tui(), session: readPaneSession, wrap: (store): Store => store, bindRouter: (): void => { } };
}

export function frontendFor(tui: () => Fleet, names: readonly RecapHostName[]): Frontend {
    const first = firstFrontend(tui, names);
    const late = new LateNotifier(first.fleet);
    return { ...first, fleet: late, bindRouter: (router): void => { late.bind(router); } };
}
