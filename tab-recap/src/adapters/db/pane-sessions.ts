import type { Database } from 'bun:sqlite';
import { sql } from 'drizzle-orm';
import type { PaneSessions } from '#src/ports/pane-sessions.ts';
import { scopeKindOf, sessionOfScope } from '#src/ports/session-scopes.ts';
import type { ScopeId, SessionId, SessionKey } from '#src/recap/domain/ids.ts';
import { ormOf, type Orm } from './orm.ts';

interface HeldRow {
    readonly scope: ScopeId;
}

export class PaneSessionsRepository implements PaneSessions {
    private readonly orm: Orm;

    constructor(db: Database) {
        this.orm = ormOf(db);
    }

    heldBy(view: ScopeId, pane: SessionKey): readonly SessionId[] {
        const rows = this.orm.all<HeldRow>(sql`SELECT scope_id AS scope FROM scope_lane WHERE view_tab = ${view} AND pane = ${pane}`);
        return rows.filter((row) => scopeKindOf(row.scope) === 'session').map((row) => sessionOfScope(row.scope));
    }
}
