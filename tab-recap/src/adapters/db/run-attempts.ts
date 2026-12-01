import type { Database } from 'bun:sqlite';
import { eq, max } from 'drizzle-orm';
import { instant, type Instant, type Unknown } from '@stateforge-labs/session-ledger';
import type { ScopeId } from '#src/recap/domain/ids.ts';
import { chapter as chapters, run as runs } from './drizzle/index.ts';
import { ormOf, type Orm } from './orm.ts';
import { guardedRead } from './rows.ts';

export interface RunAttempts {
    lastAttemptOf(scope: ScopeId): Instant | null | Unknown;
}

export class RunAttemptRows implements RunAttempts {
    private readonly orm: Orm;

    constructor(db: Database) {
        this.orm = ormOf(db);
    }

    lastAttemptOf(scope: ScopeId): Instant | null | Unknown {
        return guardedRead((): Instant | null => {
            const row = this.orm.select({ at: max(runs.at) }).from(runs).innerJoin(chapters, eq(chapters.id, runs.chapterId)).where(eq(chapters.tabId, scope)).get();
            return row?.at === null || row?.at === undefined ? null : instant(row.at);
        });
    }
}
