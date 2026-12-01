import { duration, textOf, type Duration, type Text } from '@stateforge-labs/session-ledger';
import type { Store } from '#src/adapters/db/database.ts';
import type { WorktreeRegistry } from '#src/recap/application/worktree-registry.ts';
import { boundedBy } from './bounded.ts';
import type { Logger } from './daemon-deps.ts';
import type { Hosts } from './hosts.ts';
import { SHUTDOWN_MS } from './shutdown.ts';
import { EVENT_STOP_MS, FLUSH_STOP_MS } from './timing.ts';

export interface StopLimits {
    readonly event: Duration;
    readonly shutdown: Duration;
    readonly flush: Duration;
}

export const STOP_LIMITS: StopLimits = { event: duration(EVENT_STOP_MS), shutdown: duration(SHUTDOWN_MS), flush: duration(FLUSH_STOP_MS) };

export interface StopParts {
    readonly announce: () => Promise<void>;
    readonly hosts: Pick<Hosts, 'halt' | 'release' | 'kill'>;
    readonly slots: () => Promise<void>;
    readonly flush: () => Promise<void>;
    readonly registry: Pick<WorktreeRegistry, 'stop'>;
    readonly store: Pick<Store, 'close'>;
    readonly cancels: readonly (() => void)[];
    readonly log: Logger;
    readonly limits?: StopLimits;
}

export async function failureLog(sink: Logger, what: Text, running: Promise<void>): Promise<void> {
    try {
        await running;
    } catch (error) {
        sink(textOf(`${what}: ${error instanceof Error ? error.message : String(error)}`));
    }
}

const cancelAll = (parts: StopParts): void => { parts.cancels.forEach((cancel) => { cancel(); }); };

export async function stopDaemon(parts: StopParts): Promise<void> {
    const limits = parts.limits ?? STOP_LIMITS;
    const { hosts } = parts;
    try {
        await failureLog(parts.log, textOf('stopping'), (async (): Promise<void> => {
            await boundedBy(parts.announce(), limits.event);
            await boundedBy(hosts.halt(), limits.shutdown);
            await boundedBy(parts.slots(), limits.event);
            await boundedBy(parts.flush(), limits.flush);
            await boundedBy(hosts.release(), limits.event);
        })());
    } finally {
        cancelAll(parts);
        parts.registry.stop();
        parts.store.close();
    }
}

export async function killDaemon(parts: StopParts): Promise<void> {
    cancelAll(parts);
    parts.hosts.kill();
    parts.registry.stop();
    try {
        await failureLog(parts.log, textOf('killed'), boundedBy(parts.hosts.release(), (parts.limits ?? STOP_LIMITS).event).then((): void => undefined));
    } finally {
        parts.store.close();
    }
}
