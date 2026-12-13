import type { Text } from '@stateforge-labs/session-ledger';
import type { Pid } from '#src/recap/domain/pid.ts';
import type { RefreshFirst } from '#src/ports/requests.ts';
import type { ClosedLaneIdentity } from '#src/recap/domain/closures.ts';
import type { HandoffOutcome } from '#src/recap/domain/handoff-outcome.ts';
import type { SessionKey } from '#src/recap/domain/ids.ts';

type Refusal = HandoffOutcome | null;

export interface DeliverRequest {
    readonly from: SessionKey;
    readonly to: SessionKey;
    readonly note: Text | null;
    readonly refresh: RefreshFirst;
    readonly closed: ClosedLaneIdentity | null;
}

export interface DaemonReading {
    readonly pid: Pid | null;
    readonly version: Text | null;
}

export interface DeliverDeps {
    readonly daemon: () => DaemonReading;
    readonly cliVersion: Text | null;
}

const refused = (reason: Extract<HandoffOutcome, { readonly kind: 'refused' }>['reason']): HandoffOutcome => ({ kind: 'refused', reason });

function refusedBefore(request: DeliverRequest, deps: DeliverDeps): Refusal {
    if (request.closed === null && request.from === request.to) {
        return refused('source-equals-target');
    }
    const daemon = deps.daemon();
    if (daemon.pid === null) {
        return refused('daemon-not-running');
    }
    return deps.cliVersion === null || daemon.version !== deps.cliVersion ? refused('daemon-outdated') : null;
}

export function deliverHandoff(request: DeliverRequest, deps: DeliverDeps): Promise<HandoffOutcome> {
    return Promise.resolve(refusedBefore(request, deps) ?? refused('daemon-outdated'));
}
