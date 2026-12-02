import type { Database } from 'bun:sqlite';
import { sql, type SQL } from 'drizzle-orm';
import { CLOSED_SHOWN_MS, instant, textOf, type Instant, type Text } from '@stateforge-labs/session-ledger';
import { sessionKeyOfId, sessionOfScope, type Adopted, type ClosedPair, type Restored, type ScopePair, type ScopeRows, type ScopeSeed, type ViewPane } from '#src/ports/session-scopes.ts';
import type { ScopeId } from '#src/recap/domain/ids.ts';
import { ormOf, type Orm } from './orm.ts';
import { ScopeAdoption } from './scope-adoption.ts';
import { writeTransaction } from '@stateforge-labs/session-ledger-sqlite/unstable/connection.ts';

interface LaneRow extends ViewPane {
    readonly scope: ScopeId;
    readonly closedAt: Instant | null;
}

interface PinRow extends ViewPane {
    readonly scope: ScopeId;
}

interface TabRow {
    readonly tab: ScopeId;
}

interface KeyRow {
    readonly key: Text;
}

const pairOf = (row: LaneRow): ScopePair => ({ view: row.view, pane: row.pane, scope: row.scope, key: sessionKeyOfId(sessionOfScope(row.scope)) });

const scopeList = (scopes: readonly ScopeId[]): SQL<ScopeId> => sql<ScopeId>`${sql.join(scopes.map((scope) => sql`${scope}`), sql`, `)}`;

export class SessionScopesRepository implements ScopeRows {
    private readonly db: Database;
    private readonly orm: Orm;
    private readonly adoption: ScopeAdoption;
    private readonly log: (line: Text) => void;

    constructor(db: Database, log: (line: Text) => void) {
        this.db = db;
        this.orm = ormOf(db);
        this.adoption = new ScopeAdoption(db, log);
        this.log = log;
    }

    restore(since: Instant): Restored {
        const lanes = this.orm.all<LaneRow>(sql`SELECT view_tab AS view, pane, scope_id AS scope, closed_at AS closedAt FROM scope_lane WHERE closed_at IS NULL OR closed_at >= ${since} ORDER BY first_seen, view_tab, pane`);
        const open = lanes.filter((row) => row.closedAt === null).map(pairOf);
        const closed = lanes.flatMap((row): ClosedPair[] => (row.closedAt === null ? [] : [Object.assign(pairOf(row), { closedAt: row.closedAt })]));
        const pins = this.orm.all<PinRow>(sql`SELECT scope_id AS scope, pinned_tab AS view, pinned_pane AS pane FROM session_scope`).map((row): readonly [ScopeId, ViewPane] => [row.scope, { view: row.view, pane: row.pane }]);
        return { open, closed, pins: new Map(pins) };
    }

    adopt(seed: ScopeSeed, at: Instant): void {
        this.adoption.adopt(seed, at);
    }

    held(pair: ScopePair, at: Instant): void {
        this.guarded(() => {
            this.orm.run(sql`INSERT INTO scope_lane (view_tab, pane, scope_id, first_seen, last_seen, closed_at)
                SELECT ${pair.view}, ${pair.pane}, ${pair.scope}, ${at}, ${at}, NULL WHERE EXISTS (SELECT 1 FROM tab WHERE id = ${pair.view}) AND EXISTS (SELECT 1 FROM tab WHERE id = ${pair.scope})
                ON CONFLICT (view_tab, pane, scope_id) DO UPDATE SET last_seen = MAX(scope_lane.last_seen, excluded.last_seen), closed_at = NULL`);
        });
    }

    released(pair: ScopePair, at: Instant): void {
        this.guarded(() => {
            this.orm.run(sql`UPDATE scope_lane SET closed_at = ${at} WHERE view_tab = ${pair.view} AND pane = ${pair.pane} AND scope_id = ${pair.scope} AND closed_at IS NULL`);
        });
    }

    adopted(view: ScopeId, scopes: readonly ScopeId[], at: Instant): Adopted {
        const origins = this.orm.all<TabRow>(sql`SELECT DISTINCT t.tab_id AS tab FROM session_origin o JOIN transcript t ON t.id = o.transcript_id WHERE o.scope_id IN (${scopeList(scopes)})`);
        const since = instant(at - CLOSED_SHOWN_MS);
        const shown = sql`(f.state = 'open' OR f.closed_at >= ${since})`;
        const taken = sql`(EXISTS (SELECT 1 FROM adopted_fact a WHERE a.from_fact = f.id AND a.scope_id IN (${scopeList(scopes)})) OR EXISTS (SELECT 1 FROM origin_shadow s WHERE s.fact_id = f.id AND s.scope_id IN (${scopeList(scopes)})))`;
        const tasks = this.orm.all<KeyRow>(sql`SELECT t.key FROM task t WHERE t.tab_id = ${view}
            AND EXISTS (SELECT 1 FROM fact f WHERE f.task_id = t.id AND ${shown} AND ${taken})
            AND NOT EXISTS (SELECT 1 FROM fact f WHERE f.task_id = t.id AND ${shown} AND NOT ${taken})`);
        return { origins: new Set(origins.map((row) => row.tab)), tasks: new Set(tasks.map((row) => row.key)) };
    }

    private guarded(work: () => void): void {
        try {
            writeTransaction(this.db, work);
        } catch (error) {
            this.log(textOf(`session scopes: ${error instanceof Error ? error.message : String(error)}`));
        }
    }
}
