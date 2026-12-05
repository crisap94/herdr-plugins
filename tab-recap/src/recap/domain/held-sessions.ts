import type { Instant } from '@stateforge-labs/session-ledger';
import type { SessionId } from './ids.ts';

export interface HeldSession {
    readonly session: SessionId;
    readonly firstSeen: Instant;
    readonly lastSeen: Instant;
}

export type ClaimStanding = 'current' | 'superseded' | 'refused';

const newestSeen = (a: HeldSession, b: HeldSession): number => b.lastSeen - a.lastSeen || b.firstSeen - a.firstSeen;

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
