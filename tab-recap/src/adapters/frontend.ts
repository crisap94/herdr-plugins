import { readPaneSession } from './herdr/snapshot-reading.ts';
import { desktopFrontend } from './desktop/frontend.ts';
import type { Fleet } from '#src/ports/fleet.ts';
import type { Frontend } from '#src/ports/frontend.ts';
import type { Store } from './db/database.ts';
import { LateNotifier } from '#src/daemon/host-router.ts';
import { guiFrontend } from '#src/daemon/config.ts';

function firstFrontend(tui: () => Fleet): Frontend {
    if (guiFrontend() === 'present') {
        return desktopFrontend();
    }
    return { fleet: tui(), session: readPaneSession, wrap: (store): Store => store, bindRouter: (): void => { } };
}

export function frontendFor(tui: () => Fleet): Frontend {
    const first = firstFrontend(tui);
    const late = new LateNotifier(first.fleet);
    return { ...first, fleet: late, bindRouter: (router): void => { late.bind(router); } };
}
