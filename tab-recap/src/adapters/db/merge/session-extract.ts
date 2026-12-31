import { sql } from 'drizzle-orm';
import { sessionIdOfTranscriptPath } from '@stateforge-labs/harness-adapters';
import { closeDatabase, connect, connectReadOnly, writeTransaction } from '@stateforge-labs/session-ledger-sqlite/unstable/connection.ts';
import { latestVersion, migrate, versionOf } from '@stateforge-labs/session-ledger-sqlite/unstable/migrate.ts';
import { countOf, textOf, type Count, type Instant, type Text } from '@stateforge-labs/session-ledger';
import type { FsPath } from '#src/recap/domain/fs-path.ts';
import { parseSessionId, type SessionId } from '#src/recap/domain/ids.ts';
import { ormOf, type Orm } from '../orm.ts';
import { MIGRATIONS } from '../schema/index.ts';

export type TabNotes = 'skip' | 'origin';

export interface HomeRewrite {
    readonly from: Text;
    readonly to: Text;
}

export interface ExtractRequest {
    readonly target: FsPath;
    readonly extract: FsPath;
    readonly sessions: readonly SessionId[];
    readonly rewrite: HomeRewrite | null;
    readonly tabNotes: TabNotes;
    readonly now: Instant;
}

export interface Selection {
    readonly scoped: readonly SessionId[];
    readonly present: readonly SessionId[];
    readonly tabFiled: readonly SessionId[];
    readonly originTabs: readonly Text[];
    readonly missing: readonly SessionId[];
}

export type Extracted =
    | { readonly kind: 'extracted'; readonly selection: Selection }
    | { readonly kind: 'newer'; readonly found: Count };

export const LAPTOP_BOUND_TABLES: readonly Text[] = [
    'lane', 'closed_lane', 'compaction', 'autocompact_decision', 'autocompact_skip', 'tab_visibility', 'scope_lane', 'session_origin', 'origin_shadow',
    'ask', 'request', 'handoff_answer', 'worktree_status', 'pane_worktree', 'pane_note', 'pane_alert',
].map(textOf);

type Library = 'claude' | 'codex' | 'opencode' | 'antigravity';

const LIBRARIES: readonly Library[] = ['claude', 'codex', 'opencode', 'antigravity'];

interface Id {
    readonly id: Text;
}

interface ScopeRow {
    readonly scope: Text;
    readonly session: SessionId;
}

interface LaneRow {
    readonly tab: Text;
    readonly agent: Text;
    readonly source: Text;
}

function keepOnly(orm: Orm, table: Text, column: Text, values: readonly Text[]): void {
    const kept = values.length === 0 ? sql`` : sql` WHERE ${sql.identifier(column)} NOT IN (${sql.join(values.map((value) => sql`${value}`), sql`, `)})`;
    orm.run(sql`DELETE FROM ${sql.identifier(table)}${kept}`);
}

const encodedOf = (path: Text): Text => textOf(path.replaceAll('/', '-'));

interface TargetState {
    readonly withNotes: ReadonlySet<Text>;
    readonly sessionsWithNotes: ReadonlySet<Text>;
    readonly tabs: ReadonlySet<Text>;
}

const idSet = (rows: readonly Id[]): ReadonlySet<Text> => new Set(rows.map((row) => row.id));

function targetState(target: FsPath): TargetState {
    const db = connectReadOnly(target);
    try {
        const orm = ormOf(db);
        const noted = sql`SELECT tab_id FROM chapter UNION SELECT tab_id FROM transcript UNION SELECT tab_id FROM fact`;
        return {
            withNotes: idSet(orm.all<Id>(sql`SELECT tab_id AS id FROM (${noted})`)),
            sessionsWithNotes: idSet(orm.all<Id>(sql`SELECT session AS id FROM session_scope WHERE scope_id IN (${noted})`)),
            tabs: idSet(orm.all<Id>(sql`SELECT id FROM tab`)),
        };
    } finally {
        db.close();
    }
}

function sessionOfLane(row: LaneRow): SessionId | null {
    const library = LIBRARIES.find((one) => one === row.agent);
    const found = library === undefined ? null : sessionIdOfTranscriptPath(library, row.source);
    const parsed = found === null ? null : parseSessionId(found);
    return parsed?.kind === 'ok' ? parsed.value : null;
}

function selectionOf(orm: Orm, request: ExtractRequest): Selection {
    const wanted = new Set<string>(request.sessions);
    const target = targetState(request.target);
    const scopes = orm.all<ScopeRow>(sql`SELECT scope_id AS scope, session FROM session_scope`).filter((row) => wanted.has(row.session));
    const scopedSessions = new Set<string>(scopes.map((row) => row.session));
    const lanes = orm.all<LaneRow>(sql`SELECT tab_id AS tab, agent, source FROM transcript WHERE tab_id NOT LIKE 'ss:%' AND source <> ''`)
        .map((row) => ({ row, session: sessionOfLane(row) }))
        .filter((lane) => lane.session !== null && wanted.has(lane.session) && !scopedSessions.has(lane.session));
    const filed = new Set(lanes.flatMap((lane) => (lane.session === null ? [] : [lane.session])));
    const tabFiled = new Set([...filed].filter((session) => !target.sessionsWithNotes.has(textOf(session))));
    const presentFiled = request.sessions.filter((session) => filed.has(session) && !tabFiled.has(session));
    const fresh = lanes.filter((lane) => lane.session !== null && tabFiled.has(lane.session));
    return {
        scoped: scopes.filter((row) => !target.withNotes.has(row.scope)).map((row) => row.session),
        present: [...scopes.filter((row) => target.withNotes.has(row.scope)).map((row) => row.session), ...presentFiled],
        tabFiled: request.sessions.filter((session) => tabFiled.has(session)),
        originTabs: request.tabNotes === 'origin' ? [...new Set(fresh.map((lane) => lane.row.tab))].filter((tab) => !target.tabs.has(tab)).toSorted() : [],
        missing: request.sessions.filter((session) => !scopedSessions.has(session) && !filed.has(session)),
    };
}

function keptTabsOf(orm: Orm, selection: Selection): readonly Text[] {
    const kept = new Set<string>(selection.scoped);
    const scopes = orm.all<ScopeRow>(sql`SELECT scope_id AS scope, session FROM session_scope`).filter((row) => kept.has(row.session)).map((row) => row.scope);
    return [...scopes, ...selection.originTabs];
}

function prune(orm: Orm, kept: readonly Text[], sessions: readonly SessionId[], now: Instant): void {
    const sessionTexts = sessions.map((session) => textOf(session));
    keepOnly(orm, textOf('tab'), textOf('id'), kept);
    for (const table of LAPTOP_BOUND_TABLES) {
        orm.run(sql`DELETE FROM ${sql.identifier(table)}`);
    }
    keepOnly(orm, textOf('feed_cursor'), textOf('session'), sessionTexts);
    orm.run(sql`UPDATE tab SET column_pane = NULL, running = 0, last_seen = MAX(last_seen, ${now})`);
}

function rewritePaths(orm: Orm, rewrite: HomeRewrite | null): void {
    if (rewrite === null) {
        return;
    }
    const { from, to } = rewrite;
    orm.run(sql`UPDATE transcript SET source = ${to} || substr(source, length(${from}) + 1) WHERE source = ${from} OR substr(source, 1, length(${from}) + 1) = ${from} || '/'`);
    for (const after of ['-', '/']) {
        orm.run(sql`UPDATE transcript SET source = replace(source, '/' || ${encodedOf(from)} || ${after}, '/' || ${encodedOf(to)} || ${after})`);
    }
}

function brokenKeys(orm: Orm): readonly Text[] {
    return orm.all<{ readonly parent: Text }>(sql`SELECT DISTINCT "table" AS parent FROM pragma_foreign_key_check`).map((row) => row.parent);
}

export function filterExtract(request: ExtractRequest): Extracted {
    const db = connect(request.extract);
    try {
        const found = versionOf(db);
        if (found > latestVersion(MIGRATIONS)) {
            return { kind: 'newer', found: countOf(found) };
        }
        if (found < latestVersion(MIGRATIONS)) {
            migrate(db, MIGRATIONS);
        }
        const orm = ormOf(db);
        const selection = selectionOf(orm, request);
        writeTransaction(db, () => {
            prune(orm, keptTabsOf(orm, selection), selection.scoped, request.now);
            rewritePaths(orm, request.rewrite);
        });
        const broken = brokenKeys(orm);
        if (broken.length > 0) {
            throw new Error(`the extract breaks a foreign key in ${broken.join(', ')}`);
        }
        return { kind: 'extracted', selection };
    } finally {
        closeDatabase(db);
    }
}
