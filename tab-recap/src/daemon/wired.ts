import { must, parseNonEmptyText, type NonEmptyText } from '@stateforge-labs/session-ledger';
import { Uuid7Generator } from '#src/adapters/db/uuid7.ts';
import type { Pidfile } from '#src/adapters/os/pidfile.ts';
import type { DaemonApiPort } from '#src/ports/daemon-commands.ts';
import type { DaemonEvents } from '#src/ports/daemon-events.ts';
import type { RecapHostName } from '#src/ports/recap-host.ts';
import type { DaemonDeps, Logger, Shared } from './daemon-deps.ts';
import type { Hosts } from './hosts.ts';
import type { LiveFile } from './state.ts';

export interface Wired extends Shared {
    readonly hosts: Hosts;
    readonly wanted: () => readonly RecapHostName[];
    readonly alias: Pidfile | null;
    readonly live: LiveFile;
    readonly daemonBus: DaemonEvents;
    readonly commands: DaemonApiPort;
}

export interface DaemonCore {
    readonly deps: DaemonDeps;
    readonly log: Logger;
    readonly pidfile: Pidfile;
}

export interface WiredHolder {
    readonly wired: () => Wired;
    readonly hold: (wired: Wired) => void;
}

export function holderOf(): WiredHolder {
    const held: { current: Wired | null } = { current: null };
    return {
        wired: (): Wired => {
            if (held.current === null) {
                throw new Error('daemon commands ran before the daemon was wired');
            }
            return held.current;
        },
        hold: (wired): void => { held.current = wired; },
    };
}

const GENERATOR = new Uuid7Generator();

export function newIdOf(): NonEmptyText {
    const hex = Buffer.from(GENERATOR.next()).toString('hex');
    return must(parseNonEmptyText(`${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`));
}
