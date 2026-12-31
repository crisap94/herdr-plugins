import type { Chunk, Engine, EngineListener, EnginePort, ScopeId, SessionKey } from '@stateforge-labs/session-ledger';

export function inProcessEnginePort(engine: Engine): EnginePort {
    const fallback = new Set<EngineListener>();
    return {
        mode: 'local',
        follow: (scope, session) => { engine.follow(scope, session); },
        unfollow: (scope, key) => { engine.unfollow(scope, key); },
        followedBy: (harness, session) => engine.followedBy(harness, session),
        turnEnded: (scope, key, cause, attention) => { engine.turnEnded(scope, key, cause, attention); },
        sessionStarted: (scope, key, now) => { engine.sessionStarted(scope, key, now); },
        refresh: (scope) => engine.refresh(scope),
        flush: (scope, why) => engine.flush(scope, why),
        flushAll: () => engine.flushAll(),
        compacted: (scope, key) => engine.compacted(scope, key),
        history: (scope, key) => engine.history(scope, key),
        curate: (scope, options) => engine.curate(scope, options),
        ingest: (scope: ScopeId, key: SessionKey, chunk: Chunk): Promise<void> =>
            engine.ingest === undefined ? Promise.resolve() : engine.ingest(scope, key, chunk),
        subscribe: (listener: EngineListener): (() => void) => {
            if (engine.subscribe !== undefined) {
                return engine.subscribe(listener);
            }
            fallback.add(listener);
            return () => { fallback.delete(listener); };
        },
    };
}
