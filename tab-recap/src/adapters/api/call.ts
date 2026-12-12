import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DaemonApiPort } from '#src/ports/daemon-commands.ts';
import type { RequestPort } from '#src/ports/requests.ts';
import type { Feature } from '#src/wire/api/index.ts';
import type { Directory } from '@stateforge-labs/session-ledger';
import type { Instant } from '@stateforge-labs/session-ledger';
import type { Count, NonEmptyText, Text } from '@stateforge-labs/session-ledger';
import type { Pid } from '#src/recap/domain/pid.ts';
import type { DaemonBus } from './bus.ts';
import type { DesktopEngine } from '../desktop/engine.ts';
import type { OpenLeases } from '../desktop/lease.ts';

export interface SettingsSave {
    readonly body: Text;
    readonly rejected: Count;
}

export interface DesktopSettings {
    read(): Text;
    save(assignments: ReadonlyMap<Text, Text>): SettingsSave;
}

export type ListenerKind = 'socket' | 'tcp';

export interface ApiIdentity {
    readonly pid: Pid;
    readonly plugin: Text;
    readonly features: readonly Feature[];
    startedAt(): Instant;
}

export interface Exchange {
    readonly request: IncomingMessage;
    readonly response: ServerResponse;
    readonly listener: ListenerKind;
    readonly requestId: NonEmptyText;
    readonly gone: AbortSignal;
}

export interface ApiContext {
    readonly dir: Directory;
    readonly bus: DaemonBus;
    readonly leases: OpenLeases;
    readonly requests: Pick<RequestPort, 'request'>;
    readonly now: () => Instant;
    readonly engine?: DesktopEngine | undefined;
    readonly settings?: DesktopSettings;
    readonly commands?: DaemonApiPort;
    readonly groups?: readonly (Feature | 'health')[];
    readonly identity?: ApiIdentity;
}

export interface ApiCall {
    readonly request: IncomingMessage;
    readonly response: ServerResponse;
    readonly url: URL;
    readonly gone: AbortSignal;
    readonly body: Text;
    readonly startedAt: Instant;
}

export type Handler = (call: ApiCall, context: ApiContext, params: readonly Text[]) => void | Promise<void>;
