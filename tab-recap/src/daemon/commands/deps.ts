import { textOf, unknown, type Instant, type NonEmptyText, type Unknown } from '@stateforge-labs/session-ledger';
import type { DaemonEvents } from '#src/ports/daemon-events.ts';
import type { DaemonApiPort } from '#src/ports/daemon-commands.ts';
import type { DaemonCore, Wired } from '../wired.ts';

export interface CommandDeps {
    readonly wired: () => Wired;
    readonly daemon: DaemonCore;
    readonly bus: DaemonEvents;
    readonly newId: () => NonEmptyText;
    readonly now: () => Instant;
    readonly log: (line: NonEmptyText) => void;
}

export type CommandMaker<K extends keyof DaemonApiPort> = (deps: CommandDeps) => DaemonApiPort[K];

export function unwired(): Unknown {
    return unknown({ why: 'not-found', what: textOf('daemon command not wired') });
}
