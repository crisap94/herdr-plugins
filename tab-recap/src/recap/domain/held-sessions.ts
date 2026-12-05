import type { Instant } from '@stateforge-labs/session-ledger';
import type { SessionId } from './ids.ts';

export interface HeldSession {
    readonly session: SessionId;
    readonly firstSeen: Instant;
    readonly lastSeen: Instant;
}

export type ClaimStanding = 'current' | 'superseded' | 'refused';

type Ordering = -1 | 0 | 1;

function newestSeen(a: HeldSession, b: HeldSession): Ordering {
    if (a.lastSeen !== b.lastSeen) {
        return a.lastSeen > b.lastSeen ? -1 : 1;
    }
    if (a.firstSeen === b.firstSeen) {
        return 0;
    }
    return a.firstSeen > b.firstSeen ? -1 : 1;
}

export function claimStanding(held: readonly HeldSession[], current: SessionId, claimed: SessionId): ClaimStanding {
    if (claimed === current) {
        return 'current';
    }
    const now = held.find((each) => each.session === current);
    const [before] = held.filter((each) => each.session !== current).toSorted(newestSeen);
    if (now === undefined || before === undefined || before.session !== claimed) {
        return 'refused';
    }
    return before.lastSeen > now.firstSeen ? 'refused' : 'superseded';
}
