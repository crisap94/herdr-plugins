import type { Attention, CreateEngine, CurateOptions, Engine, EngineListener, FlushWhy } from '#src/contract/engine.ts';
import type { HistoryFact } from '#src/contract/facts.ts';
import type { AccomplishmentEstablished, LedgerEvent, TurnRecorded } from '#src/contract/events.ts';
import { instant } from '#src/contract/kernel.ts';
import { parseSessionKey, type ScopeId, type SessionKey } from '#src/contract/ids.ts';
import type { Chunk, FollowedSession, RecapCause } from '#src/contract/session.ts';
import { createEngine as createLegacyEngine, type Engine as LegacyEngine, type EngineStore } from '#src/recap/application/engine.ts';
import type { RunAccomplishment, RecapWritten, RunTurn } from '#src/recap/application/ledger-reconcile.ts';
import { compacted } from './compacted.ts';
import { createFollowSet } from './follow-set.ts';
import { followedBy, type FollowedBy } from './followed-by.ts';
import { legacyPlugsOf, type FacadePlugs, type RestoreHooks } from './plugs.ts';
import { sessionStarted, type Started } from './session-started.ts';
import type { Advance, AsyncCheckedRecapRecords, LastRun, Recap, SessionCursor } from '#src/ports/recap-records.ts';
import type { Unknown } from '#src/ports/unknowable.ts';
import { historyOf, legacySessionOf, tabOf, writtenOf } from './translate.ts';

const NO_RESTORE: RestoreHooks = { bytes: () => undefined, render: () => undefined };

const emit = (plugs: FacadePlugs, listeners: ReadonlySet<EngineListener>, make: () => LedgerEvent | null): void => {
    try {
        const event = make();
        if (event !== null) {
            plugs.on?.(event);
            for (const listener of listeners) {
                listener(event);
            }
        }
    } catch (error) {
        plugs.environment.log(`engine-adapter: ledger event failed: ${error instanceof Error ? error.message : String(error)}`);
    }
};

const turnOf = (scope: ScopeId, turn: RunTurn): TurnRecorded | null => {
    const read = parseSessionKey(turn.key);
    return read.kind === 'ok' ? { kind: 'turn-recorded', scope, key: read.value, at: instant(turn.at) } : null;
};

const accomplishmentOf = (scope: ScopeId, done: RunAccomplishment): AccomplishmentEstablished => ({
    kind: 'accomplishment-established',
    scope,
    task: done.fact.task,
    sessions: done.task.sessions.flatMap((member) => {
        const read = parseSessionKey(member);
        return read.kind === 'ok' ? [read.value] : [];
    }),
    fact: done.fact,
    at: instant(done.at),
});

const afterRunFailed = (plugs: FacadePlugs, scope: ScopeId) => (error: Error): void => {
    plugs.environment.log(`curator ${scope}: ${error.message}`);
};

const startedAfterRun = (plugs: FacadePlugs, scope: ScopeId, event: RecapWritten): void => {
    const failed = afterRunFailed(plugs, scope);
    try {
        plugs.afterRun?.(scope, event).catch(failed);
    } catch (error) {
        failed(error instanceof Error ? error : new Error(String(error)));
    }
};

const reportRun = (plugs: FacadePlugs, listeners: ReadonlySet<EngineListener>) => (event: RecapWritten): void => {
    const written = writtenOf(event);
    if (written === null) {
        plugs.environment.log(`engine-adapter: run events skipped, the tab id is empty: ${event.scope}`);
        return;
    }
    const { scope } = written;
    for (const turn of event.entries ?? []) {
        emit(plugs, listeners, () => turnOf(scope, turn));
    }
    for (const done of event.established ?? []) {
        emit(plugs, listeners, () => accomplishmentOf(scope, done));
    }
    emit(plugs, listeners, () => written);
    startedAfterRun(plugs, scope, event);
};

type Moved = Pick<Advance, 'scope' | 'sessions'>;

const unread = (cursors: readonly SessionCursor[], read: readonly SessionCursor[]): readonly SessionCursor[] =>
    cursors.filter((cursor) => !read.some((other) => other.key === cursor.key && other.transcript === cursor.transcript));

const OLD_CURSORS_PER_PANE = 4;

const keptOver = (store: EngineStore): EngineStore => {
    const read = new Map<string, readonly SessionCursor[]>();
    const withKept = (move: Moved): readonly SessionCursor[] => {
        const old = unread(read.get(move.scope) ?? [], move.sessions);
        const held = old.filter((cursor, at) => {
            const same = [...move.sessions, ...old.slice(0, at)].filter((other) => other.key === cursor.key);
            const current = same.filter((other) => move.sessions.includes(other)).length;
            return current > 0 && same.length - current < OLD_CURSORS_PER_PANE;
        });
        return [...move.sessions, ...held];
    };
    const seen = (found: Recap | null | Unknown): Recap | null | Unknown => {
        if (found !== null && !('kind' in found)) read.set(found.scope, found.sessions);
        return found;
    };
    const records: AsyncCheckedRecapRecords = {
        readRecap: async (scope): Promise<Recap | null | Unknown> => seen(await store.records.readRecap(scope)),
        lastRunOf: async (scope): Promise<LastRun | null | Unknown> => await store.records.lastRunOf(scope),
        beginRun: async (scope, backend, at): Promise<void> => { await store.records.beginRun(scope, backend, at); },
        recordRun: async (run): Promise<void> => { await store.records.recordRun({ ...run, sessions: withKept(run) }); },
        failRun: async (run): Promise<void> => { await store.records.failRun({ ...run, sessions: withKept(run) }); },
        advance: async (move): Promise<void> => { await store.records.advance({ ...move, sessions: withKept(move) }); },
    };
    return { ...store, records };
};

const legacyOf = (plugs: FacadePlugs, listeners: ReadonlySet<EngineListener>): LegacyEngine => createLegacyEngine({
    source: plugs.source,
    store: keptOver(plugs.store),
    models: plugs.models,
    environment: plugs.environment,
    settings: plugs.settings,
    ran: reportRun(plugs, listeners),
});

export type { FacadePlugs };

const historyCall = (set: ReturnType<typeof createFollowSet>, legacy: LegacyEngine, plugs: FacadePlugs) =>
    async (scope: ScopeId, key: SessionKey): Promise<readonly HistoryFact[]> => {
        const tab = tabOf(scope);
        const lane = set.find(scope, key);
        if (tab === null || lane === undefined) {
            plugs.environment.log(`engine-adapter: history skipped, the session was never followed: ${scope} ${key}`);
            return [];
        }
        return historyOf(await legacy.history(tab, lane));
    };

const turnCall = (set: ReturnType<typeof createFollowSet>, legacy: LegacyEngine, plugs: FacadePlugs) =>
    (scope: ScopeId, key: SessionKey | null, cause: RecapCause, attention: Attention = 'none'): void => {
        const tab = tabOf(scope);
        if (tab === null) { return; }
        if (key !== null && set.followed(scope, key) === undefined) {
            plugs.environment.log(`engine-adapter: turn ended for a session that is not followed: ${scope} ${key}`);
            return;
        }
        const followed = set.lanesOf(scope);
        legacy.turnEnded(tab, attention === 'needs-you' ? followed.map((one) => ({ ...one, status: 'blocked' as const })) : followed, cause);
    };

const subscribeCall = (listeners: Set<EngineListener>) => (listener: EngineListener): (() => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
};

export function engineOver(plugs: FacadePlugs): Engine {
    const set = createFollowSet();
    const listeners = new Set<EngineListener>();
    const legacy = legacyOf(plugs, listeners);
    return {
        follow: (scope: ScopeId, session: FollowedSession): void => {
            const lane = legacySessionOf(scope, session);
            if (lane === null) {
                plugs.environment.log(`engine-adapter: follow skipped, an id is empty: ${scope} ${session.key}`);
                return;
            }
            set.follow(scope, session.key, lane);
        },
        unfollow: (scope: ScopeId, key: SessionKey): void => { set.unfollow(scope, key); },
        followedBy: (harness, session): FollowedBy | null => followedBy(set, harness, session),
        turnEnded: turnCall(set, legacy, plugs),
        sessionStarted: (scope: ScopeId, key: SessionKey, now: Started): void => {
            if (set.followed(scope, key) === undefined) {
                plugs.environment.log(`engine-adapter: session started for a key that is not followed: ${scope} ${key}`);
                return;
            }
            sessionStarted(set, legacy, { scope, key }, now);
        },
        refresh: (scope: ScopeId): Promise<void> => { const tab = tabOf(scope); return tab === null ? Promise.resolve() : legacy.refresh(tab, set.lanesOf(scope)); },
        flush: (scope: ScopeId, why?: FlushWhy): Promise<void> => { const id = tabOf(scope); return id === null ? Promise.resolve() : legacy.flush(id, why); },
        flushAll: (): Promise<void> => legacy.flushAll(),
        compacted: (scope, key) => compacted(set, legacy, plugs.restore ?? NO_RESTORE, scope, key),
        history: historyCall(set, legacy, plugs),
        curate: async (scope: ScopeId, options?: CurateOptions): Promise<void> => {
            const held = tabOf(scope);
            if (held !== null && (options?.held ?? 'force') === 'force') { await legacy.flush(held, 'requested'); }
            await plugs.curate?.(scope);
        },
        ingest: (scope: ScopeId, key: SessionKey, _chunk: Chunk): Promise<void> => {
            if (set.followed(scope, key) === undefined) {
                return Promise.reject(new Error(`engine-adapter: ingest rejected, the session is not followed: ${scope} ${key}`));
            }
            return Promise.reject(new Error('engine-adapter: ingest is not supported in local mode'));
        },
        subscribe: subscribeCall(listeners),
    };
}

export const createEngine: CreateEngine = (plugs) => engineOver(legacyPlugsOf(plugs));
