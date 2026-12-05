import type { Database } from 'bun:sqlite';
import { and, desc, eq, ne } from 'drizzle-orm';
import type { PaneScopes } from '#src/ports/change-feed.ts';
import type { ScopeId, SessionKey } from '#src/recap/domain/ids.ts';
import { scopeLane } from './drizzle/index.ts';
import { ormOf, type Orm } from './orm.ts';

export class PaneScopesRepository implements PaneScopes {
    private readonly orm: Orm;

    constructor(db: Database) {
        this.orm = ormOf(db);
    }

    before(view: ScopeId, pane: SessionKey, scope: ScopeId): readonly ScopeId[] {
        return this.orm
            .select({ scope: scopeLane.scopeId })
            .from(scopeLane)
            .where(and(eq(scopeLane.viewTab, view), eq(scopeLane.pane, pane), ne(scopeLane.scopeId, scope)))
            .orderBy(desc(scopeLane.lastSeen))
            .all()
            .map((row) => row.scope);
    }
}
