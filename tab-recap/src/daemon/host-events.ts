import { textOf, type Text } from '@stateforge-labs/session-ledger';
import type { HostState } from '#src/adapters/os/hosts-file.ts';
import type { DaemonEvents } from '#src/ports/daemon-events.ts';
import type { RecapHostName } from '#src/ports/recap-host.ts';

export interface HostStates {
    states(): ReadonlyMap<RecapHostName, HostState>;
}

export interface HostFeed {
    readonly hosts: HostStates;
    readonly daemonBus: Pick<DaemonEvents, 'publish'>;
}

const SEEN = new WeakMap<object, Text>();

export function announceHosts(feed: HostFeed): void {
    const now = textOf(JSON.stringify([...feed.hosts.states()]));
    const before = SEEN.get(feed.hosts);
    SEEN.set(feed.hosts, now);
    if (before !== undefined && before !== now) { feed.daemonBus.publish('hosts', null); }
}
