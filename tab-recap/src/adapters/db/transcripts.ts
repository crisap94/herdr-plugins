import type { Database } from 'bun:sqlite';
import { and, desc, eq, ne, sql } from 'drizzle-orm';
import { must } from '@stateforge-labs/session-ledger';
import type { SessionCursor } from '@stateforge-labs/session-ledger';
import { parseCount, type Count } from '@stateforge-labs/session-ledger';
import { parsePaneId, type SessionKey, type ScopeId } from '#src/recap/domain/ids.ts';
import type { Instant } from '@stateforge-labs/session-ledger';
import { transcript } from './drizzle/index.ts';
import { ormOf, type Orm } from './orm.ts';
import { BadRow } from './rows.ts';
import { ids } from './uuid7.ts';
import type { SessionShare } from '#src/ports/session-history.ts';
import type { TranscriptFloors } from './transcript-floors.ts';

const PLACEHOLDER_AGENT = 'unknown';
const NO_SOURCE = '';
const NO_ROW = 'transcript write returned no row';

export interface TranscriptMove {
    readonly id: Uint8Array;
    readonly pane: SessionKey;
    readonly from: Count;
    readonly to: Count;
    readonly replaces: Uint8Array | null;
}

function plainId(bytes: Uint8Array): Uint8Array {
    return new Uint8Array(bytes);
}

interface IdRow {
    readonly id: Uint8Array;
}

function idOf(row: IdRow | undefined): Uint8Array {
    if (row === undefined) {
        throw new BadRow(NO_ROW);
    }
    return plainId(row.id);
}

export class TranscriptStore {
    private readonly orm: Orm;
    private readonly floors: TranscriptFloors | null;
    private readonly share: (() => SessionShare) | null;

    constructor(db: Database, floors: TranscriptFloors | null = null, share: (() => SessionShare) | null = null) {
        this.orm = ormOf(db);
        this.floors = floors;
        this.share = share;
    }

    attach(tab: ScopeId, lanes: readonly SessionCursor[], at: Instant): readonly TranscriptMove[] {
        this.orm.update(transcript).set({ attached: 0 }).where(eq(transcript.tabId, tab)).run();
        return lanes.map((lane, position) => {
            const pane = must(parsePaneId(lane.key));
            const cursor = must(parseCount(lane.cursor));
            const was = this.orm.select({ cursor: transcript.cursor }).from(transcript)
                .where(and(eq(transcript.tabId, tab), eq(transcript.pane, pane), eq(transcript.source, lane.transcript))).get() ?? null;
            const prior = was === null && lane.transcript !== NO_SOURCE
                ? this.orm.select({ id: transcript.id }).from(transcript)
                    .where(and(eq(transcript.tabId, tab), eq(transcript.pane, pane), ne(transcript.source, NO_SOURCE)))
                    .orderBy(desc(transcript.firstSeen), desc(transcript.id)).limit(1).get() ?? null
                : null;
            const from = this.fromOf(tab, lane, was === null ? null : must(parseCount(was.cursor)), cursor);
            const saved = this.orm.insert(transcript)
                .values({ id: ids.next(), tabId: tab, pane, agent: lane.agent, source: lane.transcript, attached: 1, position, cursor, tail: lane.tail, title: lane.title, lastPrompt: lane.lastPrompt, claudeNote: lane.harnessRecap, firstSeen: at })
                .onConflictDoUpdate({
                    target: [transcript.tabId, transcript.pane, transcript.source],
                    set: {
                        agent: sql`excluded.agent`,
                        attached: 1,
                        position: sql`excluded.position`,
                        cursor: sql`excluded.cursor`,
                        tail: sql`excluded.tail`,
                        title: sql`excluded.title`,
                        lastPrompt: sql`excluded.last_prompt`,
                        claudeNote: sql`excluded.claude_note`,
                    },
                })
                .returning({ id: transcript.id }).get();
            this.floors?.reservations.release(lane.agent, lane.transcript, cursor);
            return { id: idOf(saved), pane, from, to: cursor, replaces: prior === null ? null : plainId(prior.id) };
        });
    }

    private fromOf(tab: ScopeId, lane: SessionCursor, was: Count | null, to: Count): Count {
        const other = this.floors === null || this.share === null || lane.transcript === NO_SOURCE || this.share() === 'off'
            ? null
            : this.floors.maxOtherCursor(tab, lane.agent, lane.transcript);
        if (other === null) {
            return was ?? to;
        }
        return must(parseCount(Math.min(to, Math.max(was ?? 0, other))));
    }

    ofPane(tab: ScopeId, pane: SessionKey, at: Instant): Uint8Array {
        const found = this.orm.select({ id: transcript.id }).from(transcript)
            .where(and(eq(transcript.tabId, tab), eq(transcript.pane, pane)))
            .orderBy(desc(transcript.attached), desc(transcript.id)).limit(1).get();
        if (found !== undefined) {
            return plainId(found.id);
        }
        return idOf(this.orm.insert(transcript)
            .values({ id: ids.next(), tabId: tab, pane, agent: PLACEHOLDER_AGENT, source: NO_SOURCE, attached: 0, position: 0, cursor: 0, firstSeen: at })
            .returning({ id: transcript.id }).get());
    }
}
