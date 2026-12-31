import type { Attention, Engine, HistoryFact, RecapCause, SessionKey, Shown } from '@stateforge-labs/session-ledger';
import type { FlushWhy } from '#src/recap/domain/flush-why.ts';
import type { ScopeId } from '#src/recap/domain/ids.ts';
import type { FollowedSession } from '#src/recap/domain/lane.ts';
import { scopeKindOf, type ScopeBook, type ScopeTarget } from '#src/ports/session-scopes.ts';
import { followedOf, scopeOf } from './engine-adapter.ts';
import { issuerOf } from './scope-book.ts';
import type { TabRecaps } from './tab-recaps.ts';

interface Aimed {
    readonly lane: FollowedSession;
    readonly target: ScopeTarget;
}

const aimedOf = (book: ScopeBook, view: ScopeId, lanes: readonly FollowedSession[]): readonly Aimed[] => lanes.map((lane) => ({ lane, target: book.targetOf(view, lane) }));

export function targetScopes(book: ScopeBook, view: ScopeId, lanes: readonly FollowedSession[]): readonly ScopeId[] {
    const aimed = aimedOf(book, view, lanes);
    const sessions = aimed.flatMap((one) => (scopeKindOf(one.target.scope) === 'session' ? [one.target.scope] : []));
    const own = sessions.length === 0 || aimed.some((one) => scopeKindOf(one.target.scope) === 'view') ? [view] : [];
    return [...new Set([...sessions, ...own])];
}

const needsOf = (book: ScopeBook, view: ScopeId, lanes: readonly FollowedSession[], scope: ScopeId): Attention =>
    aimedOf(book, view, lanes).some((one) => one.target.scope === scope && one.lane.status === 'blocked') ? 'needs-you' : 'none';

function followFallback(engine: Engine, remembered: Map<ScopeId, readonly SessionKey[]>, view: ScopeId, aimed: readonly Aimed[]): void {
    const scope = scopeOf(view);
    if (scope === null) {
        return;
    }
    const sessions = aimed.filter((one) => scopeKindOf(one.target.scope) === 'view').flatMap((one) => { const followed = followedOf(one.lane); return followed === null ? [] : [followed]; });
    const keys = sessions.map((session) => session.key);
    const previous = remembered.get(view) ?? [];
    if (JSON.stringify(previous) !== JSON.stringify(keys)) {
        previous.forEach((key) => { engine.unfollow(scope, key); });
    }
    sessions.forEach((session) => { engine.follow(scope, session); });
    remembered.set(view, keys);
}

function followScopes(engine: Engine, book: ScopeBook, view: ScopeId, aimed: readonly Aimed[]): void {
    for (const { lane, target } of aimed) {
        const issuer = scopeKindOf(target.scope) === 'session' ? issuerOf(book, target.scope) : null;
        const followed = followedOf(lane);
        if (issuer !== null && issuer.view === view && issuer.pane === lane.pane && followed !== null) {
            engine.follow(target.scope, { ...followed, key: target.key });
        }
    }
}

export function scopedRecaps(engine: Engine, book: ScopeBook): TabRecaps {
    const remembered = new Map<ScopeId, readonly SessionKey[]>();
    const sync = (view: ScopeId, lanes: readonly FollowedSession[]): void => {
        const { detached } = book.attach(view, lanes);
        const aimed = aimedOf(book, view, lanes);
        followFallback(engine, remembered, view, aimed);
        followScopes(engine, book, view, aimed);
        detached.filter((pair) => scopeKindOf(pair.scope) === 'session' && book.viewsOf(pair.scope).length === 0).forEach((pair) => { engine.unfollow(pair.scope, pair.key); });
    };
    return {
        sync,
        turnEnded: (view: ScopeId, lanes: readonly FollowedSession[], cause: RecapCause): void => {
            sync(view, lanes);
            targetScopes(book, view, lanes).forEach((scope) => { engine.turnEnded(scope, null, cause, needsOf(book, view, lanes, scope)); });
        },
        refresh: async (view: ScopeId, lanes: readonly FollowedSession[]): Promise<void> => {
            sync(view, lanes);
            await Promise.all(targetScopes(book, view, lanes).map((scope) => engine.refresh(scope)));
        },
        flush: async (view: ScopeId, why?: FlushWhy): Promise<void> => {
            await Promise.all([...book.scopesOf(view).map((scope) => scope.scope), view].map((scope) => engine.flush(scope, why)));
        },
        flushAll: (): Promise<void> => engine.flushAll(),
        history: (view: ScopeId, lane: FollowedSession): Promise<readonly HistoryFact[]> => {
            const target = book.targetOf(view, lane);
            return engine.history(target.scope, target.key);
        },
    };
}

export const scopedVisible = (watching: (scope: ScopeId) => Shown, book: Pick<ScopeBook, 'viewsOf'>) => (scope: ScopeId): Shown => {
    if (scopeKindOf(scope) === 'view') {
        return watching(scope);
    }
    return book.viewsOf(scope).some((held) => watching(held.view) === 'shown') ? 'shown' : 'hidden';
};
