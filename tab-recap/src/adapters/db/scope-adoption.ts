import type { Database } from 'bun:sqlite';
import { sql } from 'drizzle-orm';
import { CLOSED_SHOWN_MS, countOf, instant, textOf, type Count, type Instant, type Text } from '@stateforge-labs/session-ledger';
import { writeTransaction } from '@stateforge-labs/session-ledger-sqlite/unstable/connection.ts';
import { sessionKeyOfId, type ScopeSeed } from '#src/ports/session-scopes.ts';
import type { ScopeId } from '#src/recap/domain/ids.ts';
import type { Presence } from '#src/recap/domain/presence.ts';
import { insertAdoptedFact, insertChapter, insertFact, insertOriginShadow, insertRun, insertRunTask, insertRunTaskLane, insertSessionOrigin, insertSessionScope, insertTab, insertTask, insertTranscript, type Copied, type Imported, type ScopeLane } from './adoption-insert.ts';
import { ormOf, type Orm } from './orm.ts';
import { carryShadows, carryTranscripts, NOTHING_PICKED, pickCarry, pickRun, pickTasks, type FactRow, type Picked, type PickedRun, type PickedTask } from './scope-carry.ts';
import { originsOf, shadowsOf, spanOf, type Born, type Origin, type OriginLane } from './session-index.ts';
import { ids } from './uuid7.ts';

interface Plan {
    readonly carry: readonly Uint8Array[];
    readonly origins: readonly Origin[];
    readonly shadows: readonly Uint8Array[];
    readonly runs: readonly PickedRun[];
    readonly tasks: readonly PickedTask[];
}

interface Laned {
    readonly origin: Origin;
    readonly picked: Picked;
}

const hexOf = (id: Uint8Array): Text => textOf(Buffer.from(id).toString('hex'));

const EMPTY: Plan = { carry: [], origins: [], shadows: [], runs: [], tasks: [] };

function unionOf(orm: Orm, origins: readonly Origin[], since: Instant): readonly Laned[] {
    return origins.map((origin) => {
        const lanes = origin.lanes.map((lane) => lane.id);
        const run = pickRun(orm, origin.tab, lanes);
        return { origin, picked: run === null ? NOTHING_PICKED : { run, tasks: pickTasks(orm, { run, rank: origin.rank, lanes, since, born: lanes }) } };
    });
}

function bornIn(orm: Orm, { origin, picked }: Laned): readonly Born[] {
    const lanes = origin.lanes.map((lane) => lane.id);
    return picked.tasks.flatMap((task) => task.facts).map((fact): Born => ({ fact: fact.id, origin: origin.tab, span: spanOf(orm, fact.born_run, lanes) }));
}

const bornOf = (orm: Orm, laned: readonly Laned[]): readonly Born[] => laned.flatMap((one) => bornIn(orm, one));

const uniqueOf = (rows: readonly Uint8Array[]): readonly Uint8Array[] => [...new Map(rows.map((row): readonly [Text, Uint8Array] => [hexOf(row), row])).values()];

const withoutShadows = (tasks: readonly PickedTask[], shadowed: ReadonlySet<Text>): readonly PickedTask[] =>
    tasks.map((task) => ({ ...task, facts: task.facts.filter((fact) => !shadowed.has(hexOf(fact.id))) }));

function planOf(orm: Orm, seed: ScopeSeed, at: Instant): Plan {
    const since = instant(at - CLOSED_SHOWN_MS);
    const carried = seed.carry === null ? NOTHING_PICKED : pickCarry(orm, seed.carry.scope, seed.carry.pane, since);
    const origins = originsOf(orm, seed.agent, seed.session, seed.carry?.scope ?? null);
    const laned = unionOf(orm, origins, since);
    const covered = seed.carry === null ? [] : carryShadows(orm, seed.carry.scope, carried);
    const shadows = uniqueOf([...covered, ...shadowsOf(orm, origins, bornOf(orm, laned))]);
    const shadowed = new Set(shadows.map(hexOf));
    const union = laned.flatMap(({ picked }) => withoutShadows(picked.tasks, shadowed));
    return {
        carry: seed.carry === null ? [] : carryTranscripts(orm, seed.carry.scope, seed.carry.pane),
        origins, shadows,
        runs: [carried.run, ...laned.map(({ picked }) => picked.run)].flatMap((run) => (run === null ? [] : [run])),
        tasks: [...carried.tasks, ...union].filter((task) => task.facts.length > 0),
    };
}

const furthestOf = (origins: readonly Origin[]): OriginLane | null =>
    origins.flatMap((origin) => origin.lanes).reduce<OriginLane | null>((best, lane) => (best === null || lane.cursor > best.cursor ? lane : best), null);

const latestOf = (runs: readonly PickedRun[]): PickedRun | null => runs.reduce<PickedRun | null>((best, run) => (best === null || run.at > best.at ? run : best), null);

function keyOf(used: Set<Text>, task: PickedTask): Text {
    const key = used.has(task.key) ? textOf(`${task.key}-${task.rank}`) : task.key;
    used.add(key);
    return key;
}

function writeTasks(orm: Orm, imported: Imported, tasks: readonly PickedTask[], lane: ScopeLane | null): readonly Copied[] {
    const used = new Set<Text>();
    const copies: Copied[] = [];
    tasks.forEach((task, position) => {
        const id = ids.next();
        insertTask(orm, id, imported.scope, keyOf(used, task), task);
        insertRunTask(orm, imported.id, id, countOf(position), task.name);
        if (lane !== null) {
            insertRunTaskLane(orm, imported.id, id, lane.id);
        }
        task.facts.forEach((fact: FactRow) => { copies.push({ id: new Uint8Array(), task: id, scope: imported.scope, run: imported.id, from: fact }); });
    });
    return copies.toSorted((a, b) => Buffer.compare(a.from.id, b.from.id)).map((copy) => Object.assign(copy, { id: ids.next() }));
}

const carriedLane = (scope: ScopeId): OriginLane => ({ id: new Uint8Array(), tab: scope, source: textOf(''), cursor: countOf(0), tail: null, title: null, prompt: null, first: null });

function writeLane(orm: Orm, seed: ScopeSeed, plan: Plan, imported: Imported | null, at: Instant): ScopeLane | null {
    const furthest = furthestOf(plan.origins);
    const from = furthest ?? (imported === null ? null : carriedLane(seed.scope));
    if (from === null) {
        return null;
    }
    const lane: ScopeLane = { id: ids.next(), scope: seed.scope, key: sessionKeyOfId(seed.session), agent: textOf(seed.agent), from, attached: countOf(furthest === null ? 0 : 1) };
    insertTranscript(orm, lane, at);
    return lane;
}

function importedOf(seed: ScopeSeed, plan: Plan): Imported | null {
    const run = latestOf(plan.runs);
    return run === null || plan.tasks.length === 0 ? null : { id: ids.next(), chapter: ids.next(), scope: seed.scope, run };
}

function writeCopies(orm: Orm, imported: Imported | null, plan: Plan, lane: ScopeLane | null, at: Instant): void {
    if (imported === null) {
        return;
    }
    insertChapter(orm, imported, at);
    insertRun(orm, imported);
    for (const copy of writeTasks(orm, imported, plan.tasks, lane)) {
        insertFact(orm, copy);
        insertAdoptedFact(orm, copy);
    }
}

function writeIndex(orm: Orm, scope: ScopeId, plan: Plan): void {
    plan.carry.forEach((transcript) => { insertSessionOrigin(orm, scope, transcript, countOf(0), 'carry'); });
    plan.origins.forEach((origin) => { origin.lanes.forEach((lane) => { insertSessionOrigin(orm, scope, lane.id, origin.rank, 'union'); }); });
    plan.shadows.forEach((fact) => { insertOriginShadow(orm, scope, fact); });
}

interface One {
    readonly one: Count;
}

const presenceOf = (rows: readonly One[]): Presence => (rows.length > 0 ? 'present' : 'absent');

const knownScope = (orm: Orm, scope: ScopeId): Presence => presenceOf(orm.all<One>(sql`SELECT 1 AS one FROM session_scope WHERE scope_id = ${scope}`));

const writtenScope = (orm: Orm, scope: ScopeId): Presence => presenceOf(orm.all<One>(sql`SELECT 1 AS one FROM chapter WHERE tab_id = ${scope} LIMIT 1`));

export class ScopeAdoption {
    private readonly db: Database;
    private readonly orm: Orm;
    private readonly log: (line: Text) => void;

    constructor(db: Database, log: (line: Text) => void) {
        this.db = db;
        this.orm = ormOf(db);
        this.log = log;
    }

    adopt(seed: ScopeSeed, at: Instant): void {
        try {
            writeTransaction(this.db, () => { this.inside(seed, at); });
        } catch (error) {
            this.log(textOf(`session scopes: could not adopt ${seed.scope}: ${error instanceof Error ? error.message : String(error)}`));
        }
    }

    private inside(seed: ScopeSeed, at: Instant): void {
        if (knownScope(this.orm, seed.scope) === 'present') {
            return;
        }
        const plan = writtenScope(this.orm, seed.scope) === 'absent' ? planOf(this.orm, seed, at) : EMPTY;
        const imported = importedOf(seed, plan);
        insertTab(this.orm, seed.scope, at);
        insertSessionScope(this.orm, seed, imported?.id ?? null, at);
        const lane = writeLane(this.orm, seed, plan, imported, at);
        writeCopies(this.orm, imported, plan, lane, at);
        writeIndex(this.orm, seed.scope, plan);
    }
}
