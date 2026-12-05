import type { Database } from 'bun:sqlite';
import { sql } from 'drizzle-orm';
import type { Instant } from '@stateforge-labs/session-ledger';
import type { PaneSessions } from '#src/ports/pane-sessions.ts';
import { scopeKindOf, sessionOfScope } from '#src/ports/session-scopes.ts';
import type { HeldSession } from '#src/recap/domain/held-sessions.ts';
import type { ScopeId, SessionKey } from '#src/recap/domain/ids.ts';
import { ormOf, type Orm } from './orm.ts';

interface HeldRow {
    readonly scope: ScopeId;
    readonly firstSeen: Instant;
    readonly lastSeen: Instant;
}

export class PaneSessionsRepository implements PaneSessions {
    private readonly orm: Orm;

    constructor(db: Database) {
        this.orm = ormOf(db);
    }

    heldBy(view: ScopeId, pane: SessionKey): readonly HeldSession[] {
        const rows = this.orm.all<HeldRow>(sql`SELECT scope_id AS scope, first_seen AS firstSeen, last_seen AS lastSeen FROM scope_lane WHERE view_tab = ${view} AND pane = ${pane}`);
        return rows.filter((row) => scopeKindOf(row.scope) === 'session').map((row): HeldSession => ({ session: sessionOfScope(row.scope), firstSeen: row.firstSeen, lastSeen: row.lastSeen }));
    }
}
