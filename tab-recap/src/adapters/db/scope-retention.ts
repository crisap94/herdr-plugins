import type { Database } from 'bun:sqlite';
import { sql } from 'drizzle-orm';
import type { Count, Instant, SourcePath } from '@stateforge-labs/session-ledger';
import type { ClosureSweep } from '#src/ports/closed-lanes.ts';
import type { TranscriptGrowth } from '#src/ports/session-scopes.ts';
import type { ScopeId } from '#src/recap/domain/ids.ts';
import { cutoffAt } from '#src/recap/domain/retention.ts';
import { ormOf, type Orm } from './orm.ts';
import { writeTransaction } from '@stateforge-labs/session-ledger-sqlite/unstable/connection.ts';

interface SourceRow {
    readonly scope: ScopeId;
    readonly source: SourcePath;
}

interface TabRow {
    readonly tab: ScopeId;
}

const tabsOf = (rows: readonly TabRow[]): readonly ScopeId[] => rows.map((row) => row.tab);

export class ScopeRetention {
    private readonly db: Database;
    private readonly orm: Orm;
    private readonly growth: TranscriptGrowth;

    constructor(db: Database, growth: TranscriptGrowth) {
        this.db = db;
        this.orm = ormOf(db);
        this.growth = growth;
    }

    protectedOf(now: Instant, days: Count, grown: readonly ScopeId[] = this.grownOf(now, days)): readonly ScopeId[] {
        const cutoff = cutoffAt(now, days);
        if (cutoff === null) {
            return [];
        }
        const shown = tabsOf(this.orm.all<TabRow>(sql`SELECT DISTINCT s.scope_id AS tab FROM session_scope s JOIN scope_lane l ON l.scope_id = s.scope_id WHERE l.last_seen > ${cutoff}`));
        const scopes = [...new Set([...shown, ...grown])];
        return scopes.length === 0 ? [] : [...scopes, ...this.originsOf(scopes)];
    }

    touchGrown(now: Instant, days: Count): readonly ScopeId[] {
        const grown = this.grownOf(now, days);
        if (grown.length > 0) {
            writeTransaction(this.db, () => {
                grown.forEach((scope) => { this.orm.run(sql`UPDATE tab SET last_seen = MAX(last_seen, ${now}) WHERE id = ${scope}`); });
            });
        }
        return grown;
    }

    wrap(closures: ClosureSweep, days: () => Count): ClosureSweep {
        return {
            protectedTabs: (now: Instant): readonly ScopeId[] => {
                const keep = days();
                return [...new Set([...closures.protectedTabs(now), ...this.protectedOf(now, keep, this.touchGrown(now, keep))])];
            },
            expiredTabs: (now: Instant): readonly ScopeId[] => closures.expiredTabs(now),
            countOf: (tab: ScopeId): Count => closures.countOf(tab),
            pruneTab: (tab: ScopeId, now: Instant): Count => closures.pruneTab(tab, now),
        };
    }

    private grownOf(now: Instant, days: Count): readonly ScopeId[] {
        const cutoff = cutoffAt(now, days);
        if (cutoff === null) {
            return [];
        }
        const rows = this.orm.all<SourceRow>(sql`SELECT t.tab_id AS scope, t.source FROM transcript t JOIN session_scope s ON s.scope_id = t.tab_id WHERE t.source <> ''`);
        return [...new Set(rows.filter((row) => this.growth.grew(row.source, cutoff) === 'grew').map((row) => row.scope))];
    }

    private originsOf(scopes: readonly ScopeId[]): readonly ScopeId[] {
        return tabsOf(this.orm.all<TabRow>(sql`SELECT DISTINCT t.tab_id AS tab FROM session_origin o JOIN transcript t ON t.id = o.transcript_id
            WHERE o.scope_id IN (${sql.join(scopes.map((scope) => sql`${scope}`), sql`, `)})`));
    }
}
