import type { GuardedLedger, GuardedRecapRecords } from '#src/ports/guarded-reads.ts';
import { connectReadOnly } from '@stateforge-labs/session-ledger-sqlite/unstable/connection.ts';
import { ClosedLanesRepository } from './closed-lanes.ts';
import { LedgerRepository } from './ledger.ts';
import type { ClosureReader, ClosureRuns } from '#src/ports/closed-lanes.ts';
import { RecapRecordsRepository } from './recap-records.ts';
import { TabViewRowStore } from './tab-views.ts';
import type { Database } from 'bun:sqlite';
import { sql } from 'drizzle-orm';
import type { Instant } from '@stateforge-labs/session-ledger';
import { MemoryScopeBook } from '#src/engine/scope-book.ts';
import type { SessionScopes } from '#src/ports/session-scopes.ts';
import { SYSTEM_CLOCK } from '#src/ports/timers.ts';
import { loadSettings } from '#src/daemon/config.ts';
import { ormOf } from './orm.ts';
import { RunAttemptRows } from './run-attempts.ts';
import { readsScopes, scopedLedger, scopedRecords, type ScopeSettings } from './scoped-reads.ts';
import { SessionScopesRepository } from './session-scopes.ts';
import type { TabViewStore } from '#src/ports/tab-views.ts';
import type { FsPath } from '#src/recap/domain/fs-path.ts';
import type { ClosedLaneDays } from '#src/recap/domain/retention.ts';

export interface PrintStore {
    readonly ledger: GuardedLedger;
    readonly records: GuardedRecapRecords;
    readonly views: TabViewStore;
    readonly closures: ClosureReader & ClosureRuns;
    close(): void;
}

const scopesIn = (db: Database): SessionScopes => (ormOf(db).all<{ readonly name: string }>(sql`SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'scope_lane'`).length > 0 ? 'on' : 'off');

function readsOf(db: Database, closedDays: ClosedLaneDays, settings: ScopeSettings): Pick<PrintStore, 'ledger' | 'records'> {
    const ledger = new LedgerRepository(db);
    const records = new RecapRecordsRepository(db);
    if (readsScopes(settings) === 'off' || scopesIn(db) === 'off') {
        return { ledger, records };
    }
    const book = new MemoryScopeBook({ rows: new SessionScopesRepository(db, (): void => undefined), now: (): Instant => SYSTEM_CLOCK.now(), closedDays });
    book.enable('reads');
    const scoped = scopedRecords(records, book, new RunAttemptRows(db));
    return { ledger: scopedLedger(ledger, scoped, book), records: scoped };
}

export function openPrintStore(path: FsPath, closedDays: ClosedLaneDays, settings: () => ScopeSettings = loadSettings): PrintStore {
    const db = connectReadOnly(path);
    return {
        ...readsOf(db, closedDays, settings()),
        views: new TabViewRowStore(db),
        closures: new ClosedLanesRepository(db, closedDays),
        close: (): void => { db.close(); },
    };
}
