import { must } from '@stateforge-labs/session-ledger';
import { seatOf, type FollowedSession } from '#src/recap/domain/lane.ts';
import { type SessionKey, type SessionId, parseSessionId } from '#src/recap/domain/ids.ts';
import { UNREAD, type Entry, type Mark } from '@stateforge-labs/session-ledger';
import { isUnknown, type Unknown } from '@stateforge-labs/session-ledger';
import type { TranscriptRegistry } from '@stateforge-labs/session-ledger';
import { countOf } from '@stateforge-labs/session-ledger';

const TAIL_BYTES = countOf(256 * 1024);

const NOTHING: RecentTail = { entries: [], marks: [] };

export type CurrentSession = (pane: SessionKey) => Promise<SessionId | null | Unknown>;

interface RecentTail {
    readonly entries: readonly Entry[];
    readonly marks: readonly Mark[];
}

export class LaneRecent {
    private readonly transcripts: TranscriptRegistry;
    private readonly session: CurrentSession;

    constructor(transcripts: TranscriptRegistry, session: CurrentSession) {
        this.transcripts = transcripts;
        this.session = session;
    }

    private async now(lane: FollowedSession): Promise<FollowedSession> {
        const current = await this.session(lane.pane);
        return typeof current === 'string' ? { ...lane, session: must(parseSessionId(current)) } : lane;
    }

    private async tailAt(lane: FollowedSession): Promise<RecentTail | null> {
        const reader = this.transcripts.readerFor(lane.agent);
        const located = reader === undefined ? null : await reader.locate(seatOf(lane));
        if (reader === undefined || located === null || isUnknown(located)) {
            return null;
        }
        const chunk = await reader.read(located.source, UNREAD, TAIL_BYTES);
        return isUnknown(chunk) ? null : { entries: chunk.entries, marks: chunk.marks ?? [] };
    }

    private async tail(lane: FollowedSession): Promise<RecentTail> {
        return (await this.tailAt(await this.now(lane))) ?? NOTHING;
    }

    async ofSession(lane: FollowedSession, session: SessionId): Promise<readonly Entry[] | null> {
        return (await this.tailAt({ ...lane, session }))?.entries ?? null;
    }

    async of(lane: FollowedSession): Promise<readonly Entry[]> {
        return (await this.tail(lane)).entries;
    }

    async marks(lane: FollowedSession): Promise<readonly Mark[]> {
        return (await this.tail(lane)).marks;
    }
}
