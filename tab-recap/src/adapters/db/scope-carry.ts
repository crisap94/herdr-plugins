import { sql, type SQL } from 'drizzle-orm';
import { countOf, type Count, type Instant, type Text } from '@stateforge-labs/session-ledger';
import type { ScopeId, SessionKey } from '#src/recap/domain/ids.ts';
import type { Orm } from './orm.ts';
import { retiredFloor } from './retention.ts';
import { listOf } from './session-index.ts';

export interface PickedRun {
    readonly id: Uint8Array;
    readonly at: Instant;
    readonly backend: Text | null;
    readonly language: Text;
}

export interface FactRow {
    readonly id: Uint8Array;
    readonly section: Text;
    readonly text: Text;
    readonly why: Text | null;
    readonly ref: Text | null;
    readonly agent: Text | null;
    readonly first_at: Instant;
    readonly last_at: Instant;
    readonly state: Text;
    readonly closed_why: Text | null;
    readonly closed_at: Instant | null;
    readonly language: Text;
    readonly anchor: Text | null;
    readonly born_run: Uint8Array;
}

export interface PickedTask {
    readonly key: Text;
    readonly name: Text | null;
    readonly story: Text | null;
    readonly storyAt: Instant | null;
    readonly rank: Count;
    readonly facts: readonly FactRow[];
}

export interface Picked {
    readonly run: PickedRun | null;
    readonly tasks: readonly PickedTask[];
}

export type Lanes = readonly Uint8Array[] | null;

type TaskRow = Omit<PickedTask, 'rank' | 'facts'> & { readonly id: Uint8Array };

export interface TaskPick {
    readonly run: PickedRun;
    readonly rank: Count;
    readonly lanes: Lanes;
    readonly since: Instant;
    readonly born: Lanes;
}

interface Id {
    readonly id: Uint8Array;
}

export const NOTHING_PICKED: Picked = { run: null, tasks: [] };

const laned = (run: SQL<Uint8Array>, task: SQL<Uint8Array>, lanes: Lanes): SQL<Count> => (lanes === null ? sql<Count>`1` : sql<Count>`EXISTS (SELECT 1 FROM run_task_lane l WHERE l.run_id = ${run} AND l.task_id = ${task} AND l.transcript_id IN (${listOf(lanes)}))`);

export function pickRun(orm: Orm, tab: ScopeId, lanes: Lanes): PickedRun | null {
    const [good] = orm.all<PickedRun>(sql`SELECT r.id, r.at, r.backend, r.language FROM run r JOIN last_good_run g ON g.run_id = r.id JOIN chapter c ON c.id = r.chapter_id
        WHERE g.tab_id = ${tab} AND c.n >= ${retiredFloor(tab)} AND EXISTS (SELECT 1 FROM run_task t WHERE t.run_id = r.id AND ${laned(sql<Uint8Array>`r.id`, sql<Uint8Array>`t.task_id`, lanes)})`);
    if (good !== undefined || lanes === null) {
        return good ?? null;
    }
    const [newest] = orm.all<PickedRun>(sql`SELECT r.id, r.at, r.backend, r.language FROM run r JOIN chapter c ON c.id = r.chapter_id
        WHERE c.tab_id = ${tab} AND c.n >= ${retiredFloor(tab)} AND EXISTS (SELECT 1 FROM run_task_lane l WHERE l.run_id = r.id AND l.transcript_id IN (${listOf(lanes)}))
        ORDER BY r.id DESC LIMIT 1`);
    return newest ?? null;
}

function factsOf(orm: Orm, task: Uint8Array, since: Instant, born: Lanes): readonly FactRow[] {
    const read = born === null ? sql<Count>`1` : sql<Count>`EXISTS (SELECT 1 FROM run_read rr WHERE rr.run_id = f.born_run AND rr.transcript_id IN (${listOf(born)}))`;
    return orm.all<FactRow>(sql`SELECT f.id, f.section, f.text, f.why, f.ref, f.agent, f.first_at, f.last_at, f.state, f.closed_why, f.closed_at, f.language, f.anchor, f.born_run
        FROM fact f WHERE f.task_id = ${task} AND (f.state = 'open' OR f.closed_at >= ${since}) AND ${read} ORDER BY f.id`);
}

export function pickTasks(orm: Orm, pick: TaskPick): readonly PickedTask[] {
    const rows = orm.all<TaskRow>(sql`SELECT t.id, t.key, rt.name, t.story_text AS story, t.story_at AS storyAt FROM run_task rt JOIN task t ON t.id = rt.task_id
        WHERE rt.run_id = ${pick.run.id} AND ${laned(sql<Uint8Array>`rt.run_id`, sql<Uint8Array>`rt.task_id`, pick.lanes)} ORDER BY rt.position, t.key`);
    return rows.map(({ id, ...row }): PickedTask => Object.assign(row, { rank: pick.rank, facts: factsOf(orm, id, pick.since, pick.born) }));
}

function carryLanes(orm: Orm, scope: ScopeId, pane: SessionKey | null): Lanes {
    return pane === null ? null : orm.all<Id>(sql`SELECT id FROM transcript WHERE tab_id = ${scope} AND pane = ${pane}`).map((row) => row.id);
}

export function carryTranscripts(orm: Orm, scope: ScopeId, pane: SessionKey | null): readonly Uint8Array[] {
    return carryLanes(orm, scope, pane) ?? orm.all<Id>(sql`SELECT id FROM transcript WHERE tab_id = ${scope}`).map((row) => row.id);
}

export function carryShadows(orm: Orm, scope: ScopeId, picked: Picked): readonly Uint8Array[] {
    const facts = picked.tasks.flatMap((task) => task.facts.map((fact) => fact.id));
    if (facts.length === 0) {
        return [];
    }
    return orm.all<Id>(sql`SELECT f.id FROM fact f WHERE f.tab_id NOT LIKE 'ss:%'
        AND (f.id IN (SELECT a.from_fact FROM adopted_fact a WHERE a.to_fact IN (${listOf(facts)})) OR f.id IN (SELECT s.fact_id FROM origin_shadow s WHERE s.scope_id = ${scope})) ORDER BY f.id`).map((row) => row.id);
}

export function pickCarry(orm: Orm, scope: ScopeId, pane: SessionKey | null, since: Instant): Picked {
    const lanes = carryLanes(orm, scope, pane);
    if (lanes !== null && lanes.length === 0) {
        return NOTHING_PICKED;
    }
    const run = pickRun(orm, scope, lanes);
    return run === null ? NOTHING_PICKED : { run, tasks: pickTasks(orm, { run, rank: countOf(0), lanes, since, born: null }) };
}
