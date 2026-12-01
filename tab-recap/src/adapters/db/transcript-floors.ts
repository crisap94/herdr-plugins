import type { Database } from 'bun:sqlite';
import { and, asc, desc, eq, ne } from 'drizzle-orm';
import { cursorOf, must, parseCount, parseTextOrNull } from '@stateforge-labs/session-ledger';
import type { Count, Position, SourcePath } from '@stateforge-labs/session-ledger';
import type { HarnessKind, ScopeId } from '#src/recap/domain/ids.ts';
import { ReadReservations, type FloorReads } from '#src/adapters/transcripts/floored.ts';
import { transcript } from './drizzle/index.ts';
import { ormOf, type Orm } from './orm.ts';

export class TranscriptFloors implements FloorReads {
    readonly reservations = new ReadReservations();
    private readonly orm: Orm;

    constructor(db: Database) {
        this.orm = ormOf(db);
    }

    floorOf(tab: ScopeId, agent: HarnessKind, source: SourcePath): Position | null {
        const row = this.orm.select({ cursor: transcript.cursor, tail: transcript.tail }).from(transcript)
            .where(and(eq(transcript.agent, agent), eq(transcript.source, source), ne(transcript.tabId, tab)))
            .orderBy(desc(transcript.cursor), asc(transcript.firstSeen), asc(transcript.id)).limit(1).get();
        return row === undefined ? null : { cursor: cursorOf(row.cursor), tail: parseTextOrNull(row.tail) };
    }

    maxOtherCursor(tab: ScopeId, agent: HarnessKind, source: SourcePath): Count | null {
        const floor = this.floorOf(tab, agent, source);
        return floor === null ? null : must(parseCount(floor.cursor));
    }
}
