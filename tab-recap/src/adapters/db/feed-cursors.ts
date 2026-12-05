import type { Database } from 'bun:sqlite';
import { eq, lt } from 'drizzle-orm';
import { instant, type Instant } from '@stateforge-labs/session-ledger';
import { writeTransaction } from '@stateforge-labs/session-ledger-sqlite/unstable/connection.ts';
import type { FeedCursor, FeedCursors } from '#src/ports/change-feed.ts';
import type { SessionId } from '#src/recap/domain/ids.ts';
import { feedCursor } from './drizzle/index.ts';
import { ormOf, type Orm } from './orm.ts';

export class FeedCursorRepository implements FeedCursors {
    private readonly db: Database;
    private readonly orm: Orm;

    constructor(db: Database) {
        this.db = db;
        this.orm = ormOf(db);
    }

    read(session: SessionId): FeedCursor | null {
        const row = this.orm.select({ since: feedCursor.since, restore: feedCursor.restore }).from(feedCursor).where(eq(feedCursor.session, session)).get();
        return row === undefined ? null : { since: instant(row.since), restore: row.restore };
    }

    write(session: SessionId, cursor: FeedCursor, at: Instant): void {
        const values = { session, since: cursor.since, restore: cursor.restore, at };
        writeTransaction(this.db, () => {
            this.orm.insert(feedCursor).values(values).onConflictDoUpdate({ target: feedCursor.session, set: { since: values.since, restore: values.restore, at: values.at } }).run();
        });
    }

    forgetBefore(at: Instant): void {
        writeTransaction(this.db, () => {
            this.orm.delete(feedCursor).where(lt(feedCursor.at, at)).run();
        });
    }
}
