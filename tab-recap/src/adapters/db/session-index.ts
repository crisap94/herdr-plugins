import { sql, type SQL } from 'drizzle-orm';
import { sessionIdOfTranscriptPath } from '@stateforge-labs/harness-adapters';
import { countOf, instant, type Count, type Instant, type Text } from '@stateforge-labs/session-ledger';
import { type HarnessKind, type ScopeId, type SessionId } from '#src/recap/domain/ids.ts';
import type { Orm } from './orm.ts';
import { retiredFloor } from './retention.ts';

type Library = 'claude' | 'codex' | 'opencode' | 'antigravity';
const LIBRARIES: readonly Library[] = ['claude', 'codex', 'opencode', 'antigravity'];

export interface OriginLane {
    readonly id: Uint8Array;
    readonly tab: ScopeId;
    readonly source: Text;
    readonly cursor: Count;
    readonly tail: Text | null;
    readonly title: Text | null;
    readonly prompt: Text | null;
    readonly first: Instant | null;
}

export interface Origin {
    readonly tab: ScopeId;
    readonly rank: Count;
    readonly lanes: readonly OriginLane[];
}

export interface Span {
    readonly from: Count;
    readonly to: Count;
    readonly at: Instant;
}

export interface Born {
    readonly fact: Uint8Array;
    readonly origin: ScopeId;
    readonly span: Span | null;
}

interface ReadRow {
    readonly tab: ScopeId;
    readonly at: Instant;
    readonly from: Count;
    readonly to: Count;
}

interface SpanRow {
    readonly from: Count | null;
    readonly to: Count | null;
    readonly at: Instant | null;
}

export type Shadowing = 'covered' | 'open';

type Ordering = -1 | 0 | 1;

const LAST = instant(Number.MAX_SAFE_INTEGER);

const libraryOf = (agent: HarnessKind): Library | null => LIBRARIES.find((library) => library === agent) ?? null;

export const listOf = (values: readonly Uint8Array[]): SQL<Uint8Array> => sql<Uint8Array>`${sql.join(values.map((value) => sql`${value}`), sql`, `)}`;

const firstOf = (lanes: readonly OriginLane[]): Instant => instant(Math.min(...lanes.map((lane) => lane.first ?? LAST)));

const byFrom = (a: ReadRow, b: ReadRow): Ordering => {
    if (a.from === b.from) {
        return 0;
    }
    return a.from < b.from ? -1 : 1;
};

function byFirstRead(a: readonly OriginLane[], b: readonly OriginLane[]): Ordering {
    const left = firstOf(a);
    const right = firstOf(b);
    if (left !== right) {
        return left < right ? -1 : 1;
    }
    const [one] = a;
    const [two] = b;
    return (one?.tab ?? '') < (two?.tab ?? '') ? -1 : 1;
}

export function originsOf(orm: Orm, agent: HarnessKind, session: SessionId, without: ScopeId | null): readonly Origin[] {
    const library = libraryOf(agent);
    if (library === null) {
        return [];
    }
    const rows = orm.all<OriginLane>(sql`SELECT t.id, t.tab_id AS tab, t.source, t.cursor, t.tail, t.title, t.last_prompt AS prompt,
        (SELECT MIN(r.at) FROM run_read rr JOIN run r ON r.id = rr.run_id WHERE rr.transcript_id = t.id) AS first
        FROM transcript t WHERE t.agent = ${agent} AND t.tab_id NOT LIKE 'ss:%' AND t.source <> '' AND instr(t.source, ${session}) > 0 ORDER BY t.tab_id, t.id`)
        .filter((row) => sessionIdOfTranscriptPath(library, row.source) === session && row.tab !== without);
    const byTab = new Map<ScopeId, OriginLane[]>();
    for (const row of rows) {
        byTab.set(row.tab, [...byTab.get(row.tab) ?? [], row]);
    }
    return [...byTab.values()].toSorted(byFirstRead).flatMap((lanes, at): Origin[] => {
        const [lane] = lanes;
        return lane === undefined ? [] : [{ tab: lane.tab, rank: countOf(at + 1), lanes }];
    });
}

export function spanOf(orm: Orm, run: Uint8Array, lanes: readonly Uint8Array[]): Span | null {
    const [row] = orm.all<SpanRow>(sql`SELECT MIN(rr.from_cursor) AS "from", MAX(rr.to_cursor) AS "to", MAX(r.at) AS at
        FROM run_read rr JOIN run r ON r.id = rr.run_id WHERE rr.run_id = ${run} AND rr.transcript_id IN (${listOf(lanes)})`);
    if (row?.from === null || row?.to === null || row?.at === null || row === undefined || row.to <= row.from) {
        return null;
    }
    return { from: countOf(row.from), to: countOf(row.to), at: instant(row.at) };
}

function readsOf(orm: Orm, origins: readonly Origin[]): readonly ReadRow[] {
    return origins.flatMap((origin) => orm.all<ReadRow>(sql`SELECT c.tab_id AS tab, r.at, rr.from_cursor AS "from", rr.to_cursor AS "to"
        FROM run_read rr JOIN run r ON r.id = rr.run_id JOIN chapter c ON c.id = r.chapter_id
        WHERE rr.transcript_id IN (${listOf(origin.lanes.map((lane) => lane.id))}) AND c.n >= ${retiredFloor(origin.tab)} AND rr.to_cursor > rr.from_cursor`));
}

function coverOf(reads: readonly ReadRow[], span: Span): Shadowing {
    let reach = span.from;
    for (const read of reads.toSorted(byFrom)) {
        if (read.from > reach) {
            return 'open';
        }
        reach = countOf(Math.max(reach, read.to));
    }
    return reach >= span.to ? 'covered' : 'open';
}

export function shadowsOf(orm: Orm, origins: readonly Origin[], born: readonly Born[]): readonly Uint8Array[] {
    const reads = readsOf(orm, origins);
    return born.filter((one) => {
        const span = one.span;
        return span !== null && coverOf(reads.filter((read) => read.tab !== one.origin && read.at < span.at), span) === 'covered';
    }).map((one) => one.fact);
}
