import { countOf } from '@stateforge-labs/session-ledger';
import type { ScopeId, SessionKey } from '#src/recap/domain/ids.ts';
import type { FollowedSession } from '#src/recap/domain/lane.ts';
import type { Presence } from '#src/recap/domain/presence.ts';
import { scopeKindOf, sessionKeyOfId, sessionScopeOf, type AttachListener, type Attached, type BookState, type ScopeBook, type ScopePair, type ScopeTarget, type ViewPane, type ViewScope } from '#src/ports/session-scopes.ts';

type Sameness = 'same' | 'other';

const NOTHING: Attached = { attached: [], detached: [] };

const samePair = (a: ScopePair, b: ScopePair): Sameness => (a.view === b.view && a.pane === b.pane && a.scope === b.scope && a.key === b.key ? 'same' : 'other');

const missingFrom = (from: readonly ScopePair[], other: readonly ScopePair[]): readonly ScopePair[] => from.filter((pair) => !other.some((each) => samePair(each, pair) === 'same'));

export class MemoryScopeBook implements ScopeBook {
    private state: BookState = 'inert';
    private readonly panes = new Map<ScopeId, readonly ScopePair[]>();
    private readonly holders = new Map<ScopeId, readonly ViewPane[]>();
    private readonly pins = new Map<ScopeId, ViewPane>();
    private readonly ranks = new Map<ScopeId, Map<ScopeId, number>>();
    private readonly listeners: AttachListener[] = [];
    private readonly seen = new Set<ScopeId>();

    active(): BookState {
        return this.state;
    }

    enable(): void {
        this.state = 'active';
    }

    targetOf(view: ScopeId, lane: FollowedSession): ScopeTarget {
        if (this.state === 'inert' || lane.session === null) {
            return { scope: view, key: lane.pane };
        }
        return { scope: sessionScopeOf(lane.agent, lane.session), key: sessionKeyOfId(lane.session) };
    }

    attach(view: ScopeId, lanes: readonly FollowedSession[]): Attached {
        if (this.state === 'inert') {
            return NOTHING;
        }
        const before = this.panes.get(view) ?? [];
        const next = lanes.map((lane): ScopePair => ({ ...this.targetOf(view, lane), view, pane: lane.pane }));
        const attached = missingFrom(next, before);
        const detached = missingFrom(before, next);
        detached.forEach((pair) => { this.release(pair); });
        attached.forEach((pair) => { this.hold(pair); });
        this.rerank(view, next);
        if (next.length === 0) {
            this.panes.delete(view);
        } else {
            this.panes.set(view, next);
        }
        const first = !this.seen.has(view);
        this.seen.add(view);
        const fresh = attached.some((pair) => scopeKindOf(pair.scope) === 'session' && !before.some((was) => was.scope === pair.scope));
        if (first || fresh) {
            this.listeners.forEach((listener) => { listener(view); });
        }
        return { attached, detached };
    }

    synced(view: ScopeId): Presence {
        return this.state === 'inert' || this.seen.has(view) ? 'present' : 'absent';
    }

    viewsOf(scope: ScopeId): readonly ViewPane[] {
        return this.holders.get(scope) ?? [];
    }

    scopesOf(view: ScopeId): readonly ViewScope[] {
        const ranks = this.ranks.get(view);
        const seen = new Set<ScopeId>();
        return (this.panes.get(view) ?? []).flatMap((pair): ViewScope[] => {
            if (scopeKindOf(pair.scope) !== 'session' || seen.has(pair.scope)) {
                return [];
            }
            seen.add(pair.scope);
            return [{ ...pair, rank: countOf(ranks?.get(pair.scope) ?? 0) }];
        });
    }

    pinOf(scope: ScopeId): ViewPane | null {
        return this.pins.get(scope) ?? null;
    }

    onAttach(listener: AttachListener): void {
        this.listeners.push(listener);
    }

    private hold(pair: ScopePair): void {
        this.holders.set(pair.scope, [...this.viewsOf(pair.scope), { view: pair.view, pane: pair.pane }]);
        if (scopeKindOf(pair.scope) === 'session' && !this.pins.has(pair.scope)) {
            this.pins.set(pair.scope, { view: pair.view, pane: pair.pane });
        }
    }

    private release(pair: ScopePair): void {
        const left = this.viewsOf(pair.scope).filter((held) => held.view !== pair.view || held.pane !== pair.pane);
        if (left.length === 0) {
            this.holders.delete(pair.scope);
        } else {
            this.holders.set(pair.scope, left);
        }
    }

    private rerank(view: ScopeId, next: readonly ScopePair[]): void {
        const ranks = this.ranks.get(view) ?? new Map<ScopeId, number>();
        const scopes = new Set(next.map((pair) => pair.scope));
        [...ranks.keys()].filter((scope) => !scopes.has(scope)).forEach((scope) => { ranks.delete(scope); });
        for (const scope of scopes) {
            if (!ranks.has(scope)) {
                ranks.set(scope, Math.max(0, ...ranks.values()) + 1);
            }
        }
        this.ranks.set(view, ranks);
    }
}

export const issuerOf = (book: Pick<ScopeBook, 'viewsOf' | 'pinOf'>, scope: ScopeId): ViewPane | null => {
    const holders = book.viewsOf(scope);
    const pin = book.pinOf(scope);
    return holders.find((held) => pin !== null && held.view === pin.view && held.pane === pin.pane) ?? holders[0] ?? null;
};

export const paneIn = (book: Pick<ScopeBook, 'scopesOf'>, view: ScopeId, pane: SessionKey): ViewScope | null => book.scopesOf(view).find((scope) => scope.pane === pane) ?? null;

export const publishedViews = (book: Pick<ScopeBook, 'viewsOf' | 'synced'>, written: ScopeId, laned: (view: ScopeId) => Presence): readonly ScopeId[] => {
    if (scopeKindOf(written) === 'session') {
        return [...new Set(book.viewsOf(written).map((held) => held.view))];
    }
    return book.synced(written) === 'absent' && laned(written) === 'present' ? [] : [written];
};
