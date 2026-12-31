import { brand } from '#src/recap/domain/brand.ts';
import type { Count } from '#src/contract/kernel.ts';
import type { Text } from '#src/recap/domain/text.ts';
import type { LegacyFollowedSession, ScopeId } from '#src/recap/domain/followed-session-shape.ts';
import type { RecapCause } from '#src/recap/domain/recap-cause.ts';
import type { TranscriptRegistry } from '#src/ports/transcript-registry.ts';
import type { Clock } from '#src/ports/clock.ts';
import type { FactId } from '#src/recap/domain/fact.ts';
import type { Workplaces } from '#src/ports/lane-repo.ts';
import type { AnyCheckedLedger } from '#src/ports/ledger.ts';
import { blankRecap, hasRecap, type AnyCheckedRecapRecords, type SessionCursor, type RecordedRun, type Recap } from '#src/ports/recap-records.ts';
import type { RecapRequest, Writer } from '#src/ports/summarizer.ts';
import { UNREAD, sourcePathOf } from '#src/ports/transcripts.ts';
import { isUnknown, saying, type Unknown } from '#src/ports/unknowable.ts';
import type { Enumerator } from '#src/ports/enumerators.ts';
import { DEFAULT_PIPELINE, type CloseEvidence, type Pipeline } from '#src/recap/domain/pipeline.ts';
import { DEBOUNCE_OFF, type Debounce } from '#src/recap/domain/debounce.ts';
import { PACING_TURN, type Pacing, type Shown, type SmartPacing } from '#src/recap/domain/pacing.ts';
import type { FlushWhy } from '#src/contract/engine.ts';
import { AT_ONCE, sessionSet, pacedOf, pendingOf, type Pending } from './pending-plan.ts';
import { keptGrouping, type PlacedSession } from '#src/recap/domain/grouping.ts';
import { taskFactsOfAsync } from './ledger-input.ts';
import { groundOf } from './extract-ground.ts';
import type { Extracted, Ground } from './extract-job.ts';
import { extractPiped } from './extract-pipeline.ts';
import type { RecapWritten } from './ledger-reconcile.ts';
import { ADVANCED, marksOf, NOT_ADVANCED } from './boundaries.ts';
import type { WriterView } from '#src/recap/domain/writer-view.ts';
import { FRESH, inputOf, SEEN_BEFORE } from './recap-input.ts';
import { writerContext } from './writer-context.ts';
import { accomplishedOf, foldedRunAsync, throwingLedgerAsync } from './run-fold.ts';
import { CursorCarry } from './cursor-carry.ts';

import { type KeepInput, type Located, type Plan, type Prepared, type Reading, type Run, type Slot, type WrittenRun } from './recap-job-parts.ts';

export type { KeepInput } from './recap-job-parts.ts';
const [textOf, count, usd, grew, switched] = [brand<string, 'Text'>, brand<number, 'Count'>, brand<number, 'Usd'>, brand<boolean, 'Grew'>, brand<boolean, 'Switched'>];
export interface RecapJobDeps {
    readonly transcripts: TranscriptRegistry;
    readonly records: AnyCheckedRecapRecords;
    readonly ledger: AnyCheckedLedger;
    readonly repos: Workplaces;
    readonly clock: Clock;
    summarizer(): Writer;
    language(): Text;
    keepInput?(): KeepInput;
    pipeline?(): Pipeline;
    closeEvidence?(): CloseEvidence;
    writerView(): WriterView;
    debounce?(): Debounce;
    pacing?(): Pacing;
    visible?(scope: ScopeId): Shown;
    enumerator?(): Enumerator | null;
    ran?(event: RecapWritten): void;
    mint(): FactId;
    log(line: string): void;
}

const READ_BUDGET = 768 * 1024;
async function placeOf(seat: LegacyFollowedSession, repos: Workplaces): Promise<PlacedSession> {
    const found = seat.cwd === null ? null : await repos.repoOf(seat.cwd);
    const place = found?.kind === 'repo' ? found.root : seat.cwd;
    return { key: seat.key, place: place === null ? null : textOf(place) };
}

export class RecapJob {
    private readonly deps: RecapJobDeps;
    private readonly slots = new Map<string, Slot>();
    private readonly carry = new CursorCarry();

    constructor(deps: RecapJobDeps) { this.deps = deps; }

    request(scope: ScopeId, sessions: readonly LegacyFollowedSession[], cause: RecapCause): void {
        const key = String(scope);
        const slot: Slot = this.slots.get(key) ?? { scope, timer: null, flight: 'idle', pending: null, lastStart: null, lastSessions: new Set(), waiting: [], deferred: 'none' };
        this.slots.set(key, slot);
        const pacing = this.deps.pacing?.() ?? PACING_TURN;
        if (pacing.kind === 'smart') this.paced(slot, scope, sessions, cause, pacing);
        else slot.pending = pendingOf(slot, sessions, cause, this.deps.debounce?.() ?? DEBOUNCE_OFF, () => this.deps.clock.now());
        this.hurry(slot);
        this.arm(slot, scope);
    }

    private paced(slot: Slot, scope: ScopeId, sessions: Pending['sessions'], cause: RecapCause, pacing: SmartPacing): void {
        const shown = this.deps.visible?.(scope) ?? 'shown';
        slot.pending = pacedOf(slot, sessions, cause, { pacing, shown, now: this.deps.clock.now() });
        if (shown !== 'hidden' || slot.deferred === 'deferred' || slot.pending.urge !== 'paced' || slot.pending.start.kind !== 'at' || sessions.some((seat) => seat.status === 'blocked')) return;
        slot.deferred = 'deferred';
        this.deps.log(`recap ${String(scope)}: deferred (not visible)`);
    }

    flush(scope: ScopeId, why: FlushWhy = 'requested'): Promise<void> {
        const slot = this.slots.get(String(scope));
        if (slot !== undefined) this.release(slot, why);
        return this.idle(scope);
    }

    async flushAll(): Promise<void> {
        const slots = [...this.slots.values()];
        for (const slot of slots) this.release(slot, 'shutdown');
        await Promise.all(slots.map((slot) => this.idle(slot.scope)));
    }

    private release(slot: Slot, why: FlushWhy): void {
        if (slot.pending === null) return;
        if (slot.pending.start.kind === 'at') this.deps.log(`recap ${String(slot.scope)}: flushed (${why})`);
        slot.pending = { ...slot.pending, start: AT_ONCE };
        this.arm(slot, slot.scope);
    }

    private arm(slot: Slot, scope: ScopeId): void {
        if (slot.flight === 'flying') return;
        if (slot.timer !== null) clearTimeout(slot.timer);
        const pending = slot.pending;
        if (pending === null) return;
        slot.timer = setTimeout(() => { slot.pending = null; void this.fly(slot, scope, pending); }, pending.start.kind === 'after' ? pending.start.delay : Math.max(0, pending.start.deadline - Number(this.deps.clock.now())));
    }

    private async fly(slot: Slot, scope: ScopeId, pending: Pending): Promise<void> {
        slot.timer = null; slot.flight = 'flying'; slot.deferred = 'none';
        const covered = pending.start.kind === 'at' ? slot.waiting.splice(0) : [];
        const run: Run = { started: (at) => { slot.lastStart = at; slot.lastSessions = sessionSet(pending.sessions); }, advanced: (readings) => { if (readings.some((r) => r.chunk?.more === true) && slot.pending === null) slot.pending = { sessions: pending.sessions, cause: pending.cause, urge: 'forced', start: AT_ONCE, burst: null }; } };
        try { await this.recap(scope, pending.sessions, pending.cause, run); } catch (error) { this.deps.log(`recap ${scope}: ${error instanceof Error ? error.message : String(error)}`); }
        slot.flight = 'idle';
        for (const finish of slot.pending === null ? [...covered, ...slot.waiting.splice(0)] : covered) finish();
        this.hurry(slot);
        if (slot.pending !== null) this.arm(slot, scope);
    }

    private hurry(slot: Slot): void {
        if (slot.pending !== null && slot.pending.burst !== null && slot.waiting.length > 0) slot.pending = { ...slot.pending, start: AT_ONCE };
    }

    refreshNow(scope: ScopeId, sessions: readonly LegacyFollowedSession[]): Promise<void> { this.request(scope, sessions, 'requested'); return this.idle(scope); }

    idle(scope: ScopeId): Promise<void> {
        const slot = this.slots.get(String(scope));
        return slot === undefined || (slot.flight === 'idle' && slot.timer === null) ? Promise.resolve() : new Promise((resolve) => { slot.waiting.push(resolve); });
    }

    private async locate(session: LegacyFollowedSession): Promise<Located | Text> {
        const agent = session.agent;
        const reader = this.deps.transcripts.readerFor(agent);
        if (reader === undefined) return this.deps.transcripts.unavailableReason(agent);
        const located = await reader.locate(session);
        return isUnknown(located) ? saying(located.why) : { reader, source: located.source };
    }

    private async read(session: LegacyFollowedSession, prior: Recap, budget: Count): Promise<Reading> {
        const blank: SessionCursor = { key: session.key, agent: session.agent, transcript: sourcePathOf(''), cursor: UNREAD.cursor, tail: UNREAD.tail, title: session.title === null ? null : textOf(session.title), lastPrompt: null, harnessRecap: null };
        const found = await this.locate(session);
        if (typeof found === 'string') return { session, cursor: blank, chunk: null, grew: grew(false), fresh: SEEN_BEFORE, error: found };
        const was = await this.carry.cursorFor({ session: session.session, cursors: prior.sessions.filter((c) => c.key === blank.key), wanted: { ...blank, transcript: found.source }, reader: found.reader });
        const chunk = await found.reader.read(found.source, { cursor: was.cursor, tail: was.tail }, budget);
        if (isUnknown(chunk)) return { session, cursor: was, chunk: null, grew: grew(false), fresh: SEEN_BEFORE, error: saying(chunk.why) };
        const cursor: SessionCursor = { ...was, title: chunk.title ?? was.title, lastPrompt: chunk.lastPrompt ?? was.lastPrompt, harnessRecap: chunk.harnessRecap ?? was.harnessRecap };
        return { session, cursor, chunk, grew: chunk.grew, fresh: was.cursor === UNREAD.cursor ? FRESH : SEEN_BEFORE, error: null };
    }

    private async readAll(prior: Recap, sessions: readonly LegacyFollowedSession[], cause: RecapCause): Promise<readonly Reading[]> {
        const budget = count(Math.floor(READ_BUDGET / Math.max(1, sessions.length)));
        try {
            return await Promise.all(sessions.map((each) => this.read(each, prior, budget)));
        } catch (error) {
            const facts = { scope: prior.scope, at: this.deps.clock.now(), cause, backend: this.deps.summarizer().backend, costUsd: usd(0) };
            await this.deps.records.beginRun(facts.scope, facts.backend, facts.at);
            await this.deps.records.failRun({ ...facts, language: hasRecap(prior) ? prior.language : this.deps.language(), error: textOf(error instanceof Error ? error.message : String(error)), sessions: prior.sessions });
            throw error;
        }
    }

    private async recap(scope: ScopeId, sessions: readonly LegacyFollowedSession[], cause: RecapCause, run: Run): Promise<void> {
        const prior = (await this.deps.records.readRecap(scope)) ?? blankRecap(scope);
        if ('kind' in prior) return this.skipped(scope, prior);
        const found = await this.deps.ledger.keysOf(scope);
        if ('kind' in found) return this.skipped(scope, found);
        const keys = found.map(textOf);
        const want = this.deps.language();
        const moved = await this.switchedOf(prior, keys, want, cause);
        if (typeof moved !== 'boolean') return this.skipped(scope, moved);
        const readings = await this.readAll(prior, sessions, cause);
        if (cause === 'focused' && hasRecap(prior) && !moved && !readings.some((r) => r.grew)) return;
        await this.summarize(prior, readings, { want, was: hasRecap(prior) ? textOf(prior.language) : want, switched: switched(moved), cause, keys }, run);
    }

    private skipped(scope: ScopeId, failure: Unknown): void { this.deps.log(`recap ${String(scope)}: skipped, ${saying(failure.why)}`); }

    private async switchedOf(prior: Recap, keys: readonly Text[], want: Text, cause: RecapCause): Promise<boolean | Unknown> {
        if (!hasRecap(prior)) return false;
        if (prior.language !== want) return true;
        if (cause === 'focused') return false;
        for (const key of keys) {
            const open = await this.deps.ledger.openOf({ scope: prior.scope, key });
            if ('kind' in open) return open;
            if (open.some((fact) => fact.language !== want)) return true;
        }
        return false;
    }

    private async piped(summarizer: Writer, request: RecapRequest, ground: Ground): Promise<Extracted> {
        const { deps } = this;
        const closeEvidence = deps.closeEvidence?.() ?? 'off';
        try {
            return await extractPiped(summarizer, { ...request, closeEvidence }, ground, { pipeline: deps.pipeline?.() ?? DEFAULT_PIPELINE, enumerator: deps.enumerator?.() ?? null, closeEvidence, log: (line) => { deps.log(line); } });
        } catch (error) {
            const text = error instanceof Error ? error.message : String(error);
            deps.log(`recap writer: ${text}`);
            return { kind: 'failed', error: textOf(text), cost: usd(0) };
        }
    }

    private async prepared(prior: Recap, readings: readonly Reading[], plan: Plan): Promise<Prepared> {
        const now = this.deps.clock.now(); const ledger = throwingLedgerAsync(this.deps.ledger);
        const tasks = keptGrouping(prior.tasks, await Promise.all(readings.map((r) => placeOf(r.session, this.deps.repos))), plan.keys);
        const writerView = this.deps.writerView(); const facts = await Promise.all(tasks.map((task) => taskFactsOfAsync(ledger, { scope: prior.scope, key: task.id }, now)));
        const stale = facts.flatMap((task) => task.open).find((fact) => fact.language !== plan.want);
        const built = await inputOf(readings, { scope: brand<string, 'Text'>(prior.scope), repos: this.deps.repos, now, tasks, facts, writerView });
        const ground = await groundOf({ scope: brand<string, 'Text'>(prior.scope), tasks, built, entries: readings.flatMap((r) => r.chunk?.entries ?? []), ledger, now, language: brand<string, 'Text'>(plan.want) });
        const notInLanguage = built.input.ledgers.flatMap((view) => view.facts).filter((fact) => fact.state === 'open' && (built.numbering.byId.get(fact.id)?.language ?? plan.want) !== plan.want);
        return { tasks, ground, request: { input: built.input, language: brand<string, 'Text'>(plan.want), previousLanguage: brand<string, 'Text'>(stale?.language ?? plan.was), ...(notInLanguage.length === 0 ? {} : { notInLanguage }) } };
    }

    private async preparedOrFail(prior: Recap, readings: readonly Reading[], plan: Plan): Promise<Prepared> {
        try { return await this.prepared(prior, readings, plan); } catch (error) {
            const at = this.deps.clock.now();
            await this.deps.records.failRun({ scope: prior.scope, at, cause: plan.cause, backend: this.deps.summarizer().backend, costUsd: usd(0), language: plan.was, error: textOf(error instanceof Error ? error.message : String(error)), sessions: readings.map((r) => r.cursor), marks: marksOf(readings, at, NOT_ADVANCED) });
            throw error;
        }
    }

    private async summarize(prior: Recap, readings: readonly Reading[], plan: Plan, run: Run): Promise<void> {
        const errors = readings.flatMap((r) => (r.error === null ? [] : [`${r.session.key}: ${r.error}`]));
        const note = errors.length > 0 ? textOf(errors.join('; ')) : null;
        const unmoved = readings.map((r) => r.cursor);
        const advanced = readings.map((r) => (r.chunk === null ? r.cursor : { ...r.cursor, ...r.chunk.position }));
        const parts = readings.filter((r) => r.chunk !== null && r.chunk.entries.length > 0);
        const { records, clock } = this.deps;
        if (parts.length === 0 && !plan.switched) {
            await records.advance({ scope: prior.scope, at: clock.now(), error: note, sessions: advanced, marks: marksOf(readings, clock.now(), ADVANCED) });
            run.advanced(readings);
            return;
        }
        const summarizer = this.deps.summarizer();
        const began = clock.now();
        run.started(began);
        await records.beginRun(prior.scope, summarizer.backend, began);
        const { tasks, request, ground } = await this.preparedOrFail(prior, readings, plan);
        const asked = await this.piped(summarizer, request, ground);
        const facts = { scope: prior.scope, at: clock.now(), cause: plan.cause, backend: summarizer.backend, costUsd: asked.cost };
        const took = `${((facts.at - began) / 1000).toFixed(1)} s (${plan.cause})`;
        if (asked.kind === 'failed') {
            this.deps.log(`recap ${prior.scope}: failed in ${took}`);
            await records.failRun({ ...facts, language: plan.was, error: asked.error, sessions: unmoved, marks: marksOf(readings, facts.at, NOT_ADVANCED) });
            return;
        }
        this.deps.log(`recap ${prior.scope}: written in ${took}`);
        await this.written({ ...facts, language: plan.want, error: note, sessions: advanced }, { tasks, request, asked, readings, parts });
        run.advanced(readings);
    }

    private async written(base: Omit<RecordedRun, 'tasks' | 'changed' | 'refused' | 'marks' | 'input' | 'gateStats'>, run: WrittenRun): Promise<void> {
        const owner = { scope: base.scope }, marks = marksOf(run.readings, base.at, ADVANCED);
        const before = await Promise.all(run.tasks.map(async (task) => ({ task, facts: await this.deps.ledger.allOf({ ...owner, key: task.id }) })));
        const entries = run.parts.flatMap((r) => (r.chunk?.entries ?? []).filter((entry) => entry.role === 'user' && entry.queued !== true).map((entry) => ({ key: r.session.key, at: entry.at ?? base.at })));
        const folded = await foldedRunAsync(throwingLedgerAsync(this.deps.ledger), run.asked.tasks, { owner, at: base.at, language: base.language, mint: () => this.deps.mint() });
        await this.deps.records.recordRun({ ...base, tasks: run.tasks, ...folded, gateStats: run.asked.stats, marks, ...(this.deps.keepInput?.() ?? true ? { input: writerContext(run.request) } : {}) });
        const after = await Promise.all(run.tasks.map(async (task) => ({ task, facts: await this.deps.ledger.allOf({ ...owner, key: task.id }) })));
        this.deps.ran?.({ scope: brand<string, 'ScopeId'>(base.scope), turns: count(entries.length), boundary: brand<boolean, 'Boundary'>(marks.length > 0), cause: textOf(base.cause), entries, established: accomplishedOf(before, after, base.at, (failure) => this.deps.log(`recap ${base.cause}: accomplishments not reported, ${saying(failure.why)}`)) });
    }
}
