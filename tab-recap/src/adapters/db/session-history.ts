import type { Database } from 'bun:sqlite';
import { and, asc, desc, eq, exists, gte, inArray, isNotNull, ne, notLike, sql } from 'drizzle-orm';
import { sessionIdOfTranscriptPath } from '@stateforge-labs/harness-adapters';
import { countOf, instant, textOf, type Count, type Fact, type Instant, type Section, type Text } from '@stateforge-labs/session-ledger';
import { isUnknownRead } from '#src/ports/guarded-reads.ts';
import type { TabOwners } from '#src/ports/recap-host.ts';
import type { SessionHistory, SharedLane, SharedOrigin, SharedStory, SharedTask } from '#src/ports/session-history.ts';
import { parseTabId, type ScopeId, type SessionKey } from '#src/recap/domain/ids.ts';
import { chapter as chapters, fact as facts, lastGoodRun, run as runs, runRead as reads, runTask as runTasks, runTaskLane as taskLanes, task as tasks, transcript as transcripts } from './drizzle/index.ts';
import { parseLedgerFact } from './ledger-rows.ts';
import { ormOf, type Orm } from './orm.ts';
import { guardedRead } from './row-guard.ts';
import { retiredFloor } from './retention.ts';

export const SHARED_CACHE_MS = 5_000;
const MAX_ORIGINS = 3;
const MAX_TASKS = 2;
const MAX_CACHED = 256;
const SHOWN: Readonly<Record<Section, number>> = { goal: 1, needs: 3, now: 3, decisions: 3, next: 5, rules: 3, done: 0, links: 0 };

type Library = 'claude' | 'codex' | 'opencode' | 'antigravity';
const LIBRARIES: readonly Library[] = ['claude', 'codex', 'opencode', 'antigravity'];

interface Followed {
    readonly agent: Library;
    readonly session: Text;
}

interface Reader {
    readonly tab: ScopeId;
    readonly lanes: readonly Uint8Array[];
    readonly cursor: Count;
}

interface Cached {
    readonly at: Instant;
    readonly lanes: readonly SharedLane[];
}

const FACT_COLUMNS = {
    id: facts.id, section: facts.section, text: facts.text, why: facts.why, ref: facts.ref, agent: facts.agent, anchor: facts.anchor,
    first_at: facts.firstAt, last_at: facts.lastAt, state: facts.state, closed_why: facts.closedWhy, closed_at: facts.closedAt, language: facts.language,
};

type Ordering = -1 | 0 | 1;

const ordered = (a: Instant | Count, b: Instant | Count): Ordering => {
    if (a === b) {
        return 0;
    }
    return a < b ? -1 : 1;
};

const newestReader = (a: Reader, b: Reader): Ordering => ordered(b.cursor, a.cursor) || (a.tab < b.tab ? -1 : 1);

const libraryOf = (agent: Text): Library | null => LIBRARIES.find((library) => library === agent) ?? null;

function capped(open: readonly Fact[]): readonly Fact[] {
    const used = new Map<Section, number>();
    return open.filter((fact) => {
        const count = used.get(fact.section) ?? 0;
        used.set(fact.section, count + 1);
        return count < SHOWN[fact.section];
    }).toSorted((a, b) => ordered(a.firstAt, b.firstAt));
}

export class SessionHistoryRepository implements SessionHistory {
    private readonly orm: Orm;
    private readonly owners: TabOwners;
    private readonly now: () => Instant;
    private readonly cache = new Map<Text, Cached>();

    constructor(db: Database, owners: TabOwners, now: () => Instant) {
        this.orm = ormOf(db);
        this.owners = owners;
        this.now = now;
    }

    sharedFor(view: ScopeId, panes: readonly SessionKey[]): readonly SharedLane[] {
        const key = textOf(`${view}\u0000${panes.join('\u0000')}`);
        const now = this.now();
        const known = this.cache.get(key);
        if (known !== undefined && now - known.at < SHARED_CACHE_MS && now >= known.at) {
            return known.lanes;
        }
        const lanes = guardedRead(() => panes.flatMap((pane) => this.laneOf(view, pane) ?? []));
        if (isUnknownRead(lanes)) {
            return [];
        }
        if (this.cache.size >= MAX_CACHED) {
            this.cache.clear();
        }
        this.cache.set(key, { at: now, lanes });
        return lanes;
    }

    private laneOf(view: ScopeId, pane: SessionKey): SharedLane | null {
        const followed = this.followedOf(view, pane);
        if (followed === null) {
            return null;
        }
        const origins = this.readersOf(view, followed).flatMap((reader) => this.originOf(reader) ?? []).slice(0, MAX_ORIGINS);
        return origins.length === 0 ? null : { pane, origins };
    }

    private followedOf(view: ScopeId, pane: SessionKey): Followed | null {
        const row = this.orm.select({ agent: transcripts.agent, source: transcripts.source }).from(transcripts)
            .where(and(eq(transcripts.tabId, view), eq(transcripts.pane, pane), ne(transcripts.source, '')))
            .orderBy(desc(transcripts.attached), desc(transcripts.firstSeen), desc(transcripts.id)).limit(1).get();
        const agent = row === undefined ? null : libraryOf(textOf(row.agent));
        const session = row === undefined || agent === null ? null : sessionIdOfTranscriptPath(agent, row.source);
        return agent === null || session === null || session === '' ? null : { agent, session: textOf(session) };
    }

    private readersOf(view: ScopeId, followed: Followed): readonly Reader[] {
        const rows = this.orm.select({ id: transcripts.id, tab: transcripts.tabId, source: transcripts.source, cursor: transcripts.cursor }).from(transcripts)
            .where(and(eq(transcripts.agent, followed.agent), ne(transcripts.tabId, view), notLike(transcripts.tabId, 'ss:%'), ne(transcripts.source, ''), sql`instr(${transcripts.source}, ${followed.session}) > 0`))
            .orderBy(asc(transcripts.tabId), asc(transcripts.id)).all()
            .filter((row) => sessionIdOfTranscriptPath(followed.agent, row.source) === followed.session);
        const byTab = new Map<ScopeId, Reader>();
        for (const row of rows) {
            const tab = parseTabId(row.tab);
            if (tab.kind === 'ok') {
                const before = byTab.get(tab.value);
                byTab.set(tab.value, { tab: tab.value, lanes: [...(before?.lanes ?? []), row.id], cursor: countOf(Math.max(before?.cursor ?? 0, row.cursor)) });
            }
        }
        return [...byTab.values()].toSorted(newestReader);
    }

    private originOf(reader: Reader): SharedOrigin | null {
        const run = this.goodRunOf(reader) ?? this.newestRunOf(reader);
        const shared = run === null ? [] : this.taskIdsOf(reader, run).flatMap((task) => this.taskOf(reader, task) ?? []);
        return shared.length === 0 ? null : { tab: reader.tab, host: this.owners.ownerOf(reader.tab), tasks: shared };
    }

    private goodRunOf(reader: Reader): Uint8Array | null {
        const good = this.orm.select({ id: runs.id }).from(runs).innerJoin(lastGoodRun, eq(lastGoodRun.runId, runs.id)).innerJoin(chapters, eq(chapters.id, runs.chapterId))
            .where(and(eq(lastGoodRun.tabId, reader.tab), gte(chapters.n, retiredFloor(reader.tab)))).get();
        return good === undefined || this.taskIdsOf(reader, good.id).length === 0 ? null : good.id;
    }

    private newestRunOf(reader: Reader): Uint8Array | null {
        const newest = this.orm.select({ id: runs.id }).from(runs).innerJoin(chapters, eq(chapters.id, runs.chapterId))
            .where(and(eq(chapters.tabId, reader.tab), gte(chapters.n, retiredFloor(reader.tab)),
                exists(this.orm.select({ one: sql`1` }).from(taskLanes).where(and(eq(taskLanes.runId, runs.id), inArray(taskLanes.transcriptId, [...reader.lanes]))))))
            .orderBy(desc(runs.id)).limit(1).get();
        return newest?.id ?? null;
    }

    private taskIdsOf(reader: Reader, run: Uint8Array): readonly Uint8Array[] {
        const laned = exists(this.orm.select({ one: sql`1` }).from(taskLanes).where(and(eq(taskLanes.runId, run), eq(taskLanes.taskId, runTasks.taskId), inArray(taskLanes.transcriptId, [...reader.lanes]))));
        return this.orm.select({ id: runTasks.taskId }).from(runTasks).where(and(eq(runTasks.runId, run), laned))
            .orderBy(asc(runTasks.position)).limit(MAX_TASKS).all().map((row) => row.id);
    }

    private taskOf(reader: Reader, id: Uint8Array): SharedTask | null {
        const row = this.orm.select({ key: tasks.key, story: tasks.storyText, storyAt: tasks.storyAt }).from(tasks).where(eq(tasks.id, id)).get();
        if (row === undefined) {
            return null;
        }
        const key = textOf(row.key);
        const named = this.orm.select({ name: runTasks.name }).from(runTasks).where(and(eq(runTasks.taskId, id), isNotNull(runTasks.name))).orderBy(desc(runTasks.runId)).limit(1).get();
        const open = this.orm.select(FACT_COLUMNS).from(facts)
            .where(and(eq(facts.taskId, id), eq(facts.state, 'open'), exists(this.orm.select({ one: sql`1` }).from(reads).where(and(eq(reads.runId, facts.bornRun), inArray(reads.transcriptId, [...reader.lanes]))))))
            .orderBy(desc(facts.lastAt), asc(facts.id)).all().map((fact) => parseLedgerFact(fact, { scope: reader.tab, key }));
        const shown = capped(open);
        const story: SharedStory | null = row.story === null || row.storyAt === null ? null : { text: textOf(row.story), at: instant(row.storyAt) };
        return { key, name: named?.name === undefined || named.name === null ? null : textOf(named.name), story, facts: shown, more: countOf(open.length - shown.length) };
    }
}
