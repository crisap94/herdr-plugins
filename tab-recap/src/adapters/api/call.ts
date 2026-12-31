import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DaemonApiPort } from '#src/ports/daemon-commands.ts';
import type { AgentRoute } from '#src/ports/agent-tools.ts';
import type { OutboxCounts } from '#src/ports/memory-tools.ts';
import type { Feature } from '#src/wire/api/index.ts';
import type { Directory } from '@stateforge-labs/session-ledger';
import type { Instant } from '@stateforge-labs/session-ledger';
import type { NonEmptyText, Text } from '@stateforge-labs/session-ledger';
import type { Pid } from '#src/recap/domain/pid.ts';
import type { DaemonBus } from './bus.ts';
import type { DesktopEngine } from '../desktop/engine.ts';
import type { OpenLeases } from '../desktop/lease.ts';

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
    readonly now: () => Instant;
    readonly engine?: DesktopEngine | undefined;
    readonly commands?: DaemonApiPort;
    readonly agentTools?: AgentRoute | null;
    readonly outbox?: () => OutboxCounts;
    readonly groups?: readonly (Feature | 'health')[];
    readonly identity?: ApiIdentity;
}
