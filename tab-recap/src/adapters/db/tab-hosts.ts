import type { Database } from 'bun:sqlite';
import { eq, sql } from 'drizzle-orm';
import { must } from '@stateforge-labs/session-ledger';
import { writeTransaction } from '@stateforge-labs/session-ledger-sqlite/unstable/connection.ts';
import { parseRecapHostName, type RecapHostName, type TabOwners } from '#src/ports/recap-host.ts';
import { parseTabId, type ScopeId } from '#src/recap/domain/ids.ts';
import { tabHost } from './drizzle/index.ts';
import { ormOf, type Orm } from './orm.ts';

export class TabHostsRepository implements TabOwners {
    private readonly db: Database;
    private readonly orm: Orm;

    constructor(db: Database) {
        this.db = db;
        this.orm = ormOf(db);
    }

    ownerOf(tab: ScopeId): RecapHostName | null {
        const row = this.orm.select({ host: tabHost.host }).from(tabHost).where(eq(tabHost.tabId, tab)).get();
        if (row === undefined) {
            return null;
        }
        const host = parseRecapHostName(row.host);
        return host.kind === 'ok' ? host.value : null;
    }

    owned(host: RecapHostName): ReadonlySet<ScopeId> {
        return new Set(this.orm.select({ tab: tabHost.tabId }).from(tabHost).where(eq(tabHost.host, host)).all().map((row) => must(parseTabId(row.tab))));
    }

    claim(tab: ScopeId, host: RecapHostName): void {
        this.orm.run(sql`INSERT OR IGNORE INTO tab_host (tab_id, host) VALUES (${tab}, ${host})`);
    }

    claimUnowned(host: RecapHostName): void {
        this.orm.run(sql`INSERT OR IGNORE INTO tab_host (tab_id, host) SELECT id, ${host} FROM tab WHERE id NOT IN (SELECT tab_id FROM tab_host)`);
    }

    claimWith<T>(tab: ScopeId, host: RecapHostName, work: () => T): T {
        return writeTransaction(this.db, () => {
            const done = work();
            this.claim(tab, host);
            return done;
        });
    }
}
