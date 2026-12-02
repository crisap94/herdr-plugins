import { sql } from 'drizzle-orm';
import type { Count, Instant, Text } from '@stateforge-labs/session-ledger';
import type { ScopeSeed } from '#src/ports/session-scopes.ts';
import type { ScopeId, SessionKey } from '#src/recap/domain/ids.ts';
import type { Orm } from './orm.ts';
import type { FactRow, PickedRun, PickedTask } from './scope-carry.ts';
import type { OriginLane } from './session-index.ts';

export type OriginKind = 'union' | 'carry';

export interface ScopeLane {
    readonly id: Uint8Array;
    readonly scope: ScopeId;
    readonly key: SessionKey;
    readonly agent: Text;
    readonly from: OriginLane;
    readonly attached: Count;
}

export interface Imported {
    readonly id: Uint8Array;
    readonly chapter: Uint8Array;
    readonly scope: ScopeId;
    readonly run: PickedRun;
}

export interface Copied {
    readonly id: Uint8Array;
    readonly task: Uint8Array;
    readonly scope: ScopeId;
    readonly run: Uint8Array;
    readonly from: FactRow;
}

export function insertTab(orm: Orm, scope: ScopeId, at: Instant): void {
    orm.run(sql`INSERT OR IGNORE INTO tab (id, first_seen, last_seen, running) VALUES (${scope}, ${at}, ${at}, 0)`);
}

export function insertChapter(orm: Orm, imported: Imported, at: Instant): void {
    orm.run(sql`INSERT INTO chapter (id, tab_id, n, started_at) VALUES (${imported.chapter}, ${imported.scope}, 1, ${at})`);
}

export function insertRun(orm: Orm, imported: Imported): void {
    orm.run(sql`INSERT INTO run (id, chapter_id, at, cause, backend, language, cost_micro_usd, error) VALUES (${imported.id}, ${imported.chapter}, ${imported.run.at}, 'imported', ${imported.run.backend}, ${imported.run.language}, 0, NULL)`);
}

export function insertTask(orm: Orm, id: Uint8Array, scope: ScopeId, key: Text, task: PickedTask): void {
    orm.run(sql`INSERT INTO task (id, tab_id, key, story_text, story_at) VALUES (${id}, ${scope}, ${key}, ${task.story}, ${task.storyAt})`);
}

export function insertRunTask(orm: Orm, run: Uint8Array, task: Uint8Array, position: Count, name: Text | null): void {
    orm.run(sql`INSERT INTO run_task (run_id, task_id, position, name) VALUES (${run}, ${task}, ${position}, ${name})`);
}

export function insertRunTaskLane(orm: Orm, run: Uint8Array, task: Uint8Array, transcript: Uint8Array): void {
    orm.run(sql`INSERT INTO run_task_lane (run_id, task_id, transcript_id, position) VALUES (${run}, ${task}, ${transcript}, 0)`);
}

export function insertTranscript(orm: Orm, lane: ScopeLane, at: Instant): void {
    orm.run(sql`INSERT INTO transcript (id, tab_id, pane, agent, source, attached, position, cursor, tail, title, last_prompt, first_seen)
        VALUES (${lane.id}, ${lane.scope}, ${lane.key}, ${lane.agent}, ${lane.from.source}, ${lane.attached}, 0, ${lane.from.cursor}, ${lane.from.tail}, ${lane.from.title}, ${lane.from.prompt}, ${at})`);
}

export function insertFact(orm: Orm, fact: Copied): void {
    const from = fact.from;
    orm.run(sql`INSERT INTO fact (id, tab_id, task_id, section, text, why, ref, agent, first_at, last_at, state, closed_why, closed_at, born_run, last_run, language, anchor)
        VALUES (${fact.id}, ${fact.scope}, ${fact.task}, ${from.section}, ${from.text}, ${from.why}, ${from.ref}, ${from.agent}, ${from.first_at}, ${from.last_at}, ${from.state}, ${from.closed_why}, ${from.closed_at}, ${fact.run}, ${fact.run}, ${from.language}, ${from.anchor})`);
}

export function insertAdoptedFact(orm: Orm, fact: Copied): void {
    orm.run(sql`INSERT INTO adopted_fact (to_fact, from_fact, scope_id) VALUES (${fact.id}, ${fact.from.id}, ${fact.scope})`);
}

export function insertSessionOrigin(orm: Orm, scope: ScopeId, transcript: Uint8Array, rank: Count, kind: OriginKind): void {
    orm.run(sql`INSERT INTO session_origin (scope_id, transcript_id, rank, kind) VALUES (${scope}, ${transcript}, ${rank}, ${kind})`);
}

export function insertOriginShadow(orm: Orm, scope: ScopeId, fact: Uint8Array): void {
    orm.run(sql`INSERT INTO origin_shadow (scope_id, fact_id) VALUES (${scope}, ${fact})`);
}

export function insertSessionScope(orm: Orm, seed: ScopeSeed, adopted: Uint8Array | null, at: Instant): void {
    orm.run(sql`INSERT INTO session_scope (scope_id, agent, session, pinned_tab, pinned_pane, adopted_run, at)
        VALUES (${seed.scope}, ${seed.agent}, ${seed.session}, ${seed.pin.view}, ${seed.pin.pane}, ${adopted}, ${at})`);
}
