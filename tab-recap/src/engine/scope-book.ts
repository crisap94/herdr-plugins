import { countOf, instant, textOf, type Count, type Instant, type Text } from '@stateforge-labs/session-ledger';
import type { ScopeId, SessionKey } from '#src/recap/domain/ids.ts';
import type { FollowedSession } from '#src/recap/domain/lane.ts';
import type { Presence } from '#src/recap/domain/presence.ts';
import { closedCutoffOf, DEFAULT_CLOSED_LANE_DAYS, type ClosedLaneDays } from '#src/recap/domain/retention.ts';
import { agentOfScope, NONE_ADOPTED, scopeKindOf, sessionKeyOfId, sessionOfScope, sessionScopeOf, type Adopted, type AttachListener, type Attached, type BookState, type BookUse, type CarryFrom, type ClosedPair, type ScopeBook, type ScopeKind, type ScopePair, type ScopeRows, type ScopeTarget, type ViewPane, type ViewScope } from '#src/ports/session-scopes.ts';
type Sameness = 'same' | 'other';

type Ordering = -1 | 0 | 1;

const NOTHING: Attached = { attached: [], detached: [] };

const samePair = (a: ScopePair, b: ScopePair): Sameness => (a.view === b.view && a.pane === b.pane && a.scope === b.scope && a.key === b.key ? 'same' : 'other');

const missingFrom = (from: readonly ScopePair[], other: readonly ScopePair[]): readonly ScopePair[] => from.filter((pair) => !other.some((each) => samePair(each, pair) === 'same'));

export interface BookParts {
    readonly rows: ScopeRows | null;
    readonly now: () => Instant;
    readonly closedDays: ClosedLaneDays;
}

const NO_ROWS: BookParts = { rows: null, now: (): Instant => instant(Date.now()), closedDays: DEFAULT_CLOSED_LANE_DAYS };

const TOUCH_MS = 60_000;

const pairKey = (pair: ScopePair): Text => textOf(`${pair.view}\u0000${pair.pane}\u0000${pair.scope}`);

const kindOfPair = (pair: ScopePair): ScopeKind => scopeKindOf(pair.scope);

const newestClosed = (a: ClosedPair, b: ClosedPair): Ordering => {
    if (a.closedAt === b.closedAt) {
        return 0;
    }
    return a.closedAt > b.closedAt ? -1 : 1;
};

export class MemoryScopeBook implements ScopeBook {
    private state: BookState = 'inert';
    private use: BookUse = 'follows';
    private readonly parts: BookParts;
    private readonly panes = new Map<ScopeId, readonly ScopePair[]>();
    private readonly holders = new Map<ScopeId, readonly ViewPane[]>();
    private readonly pins = new Map<ScopeId, ViewPane>();
    private readonly ranks = new Map<ScopeId, Map<ScopeId, number>>();
    private readonly listeners: AttachListener[] = [];
    private readonly seen = new Set<ScopeId>();
    private readonly restored = new Map<ScopeId, readonly ScopePair[]>();
    private readonly closed = new Map<string, ClosedPair>();
    private readonly touched = new Map<string, Instant>();

    constructor(parts: BookParts = NO_ROWS) {
        this.parts = parts;
    }

    active(): BookState {
        return this.state;
    }

    enable(use: BookUse = 'follows'): void {
        this.state = 'active';
        this.use = use;
        const rows = this.parts.rows?.restore(this.closedSince());
        if (rows === undefined) {
            return;
        }
        rows.pins.forEach((pin, scope) => { this.pins.set(scope, pin); });
        rows.closed.forEach((pair) => { this.closed.set(pairKey(pair), pair); });
        const byView = new Map<ScopeId, readonly ScopePair[]>();
        rows.open.forEach((pair) => { byView.set(pair.view, [...byView.get(pair.view) ?? [], pair]); });
        byView.forEach((pairs, view) => { this.restored.set(view, pairs); });
        if (use === 'reads') {
            byView.forEach((pairs, view) => { this.panes.set(view, pairs); pairs.forEach((pair) => { this.hold(pair); }); this.rerank(view, pairs); });
        }
    }

    adoptedOf(view: ScopeId): Adopted {
        const scopes = this.scopesOf(view).map((one) => one.scope);
        return this.state === 'inert' || this.parts.rows === null || scopes.length === 0 ? NONE_ADOPTED : this.parts.rows.adopted(view, scopes, this.parts.now());
    }

    targetOf(view: ScopeId, lane: FollowedSession): ScopeTarget {
        if (this.state === 'inert' || lane.session === null) {
            return { scope: view, key: lane.pane };
        }
        return { scope: sessionScopeOf(lane.agent, lane.session), key: sessionKeyOfId(lane.session) };
    }

    attach(view: ScopeId, lanes: readonly FollowedSession[]): Attached {
        if (this.state === 'inert' || this.use === 'reads') {
            return NOTHING;
        }
        const before = this.panes.get(view) ?? [];
        const next = lanes.map((lane): ScopePair => ({ ...this.targetOf(view, lane), view, pane: lane.pane }));
        const attached = missingFrom(next, before);
        const detached = missingFrom(before, next);
        this.adopt(attached, [...before, ...(this.restored.get(view) ?? [])]);
        detached.forEach((pair) => { this.release(pair); });
        attached.forEach((pair) => { this.hold(pair); });
        this.persist(view, next, detached);
        this.rerank(view, next);
        if (next.length === 0) {
            this.panes.delete(view);
        } else {
            this.panes.set(view, next);
        }
        const first = !this.seen.has(view);
        this.seen.add(view);
        const fresh = attached.some((pair) => kindOfPair(pair) === 'session' && !before.some((was) => was.scope === pair.scope));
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
        const live = (this.panes.get(view) ?? []).flatMap((pair): ViewScope[] => {
            if (kindOfPair(pair) !== 'session' || seen.has(pair.scope)) {
                return [];
            }
            seen.add(pair.scope);
            return [{ ...pair, rank: countOf(ranks?.get(pair.scope) ?? 0) }];
        });
        return this.state === 'inert' ? [] : [...live, ...this.closedOf(view, seen, countOf(Math.max(0, ...ranks?.values() ?? [])))];
    }

    pinOf(scope: ScopeId): ViewPane | null {
        return this.pins.get(scope) ?? null;
    }

    onAttach(listener: AttachListener): void {
        this.listeners.push(listener);
    }

    private closedOf(view: ScopeId, live: ReadonlySet<ScopeId>, top: Count): readonly ViewScope[] {
        const since = this.closedSince();
        const panes = new Set((this.panes.get(view) ?? []).map((pair) => pair.pane));
        const shown = [...this.closed.values()].filter((pair) => pair.view === view && pair.closedAt >= since && !live.has(pair.scope) && !panes.has(pair.pane)).toSorted(newestClosed);
        const scopes = [...new Map(shown.map((pair) => [pair.scope, pair])).values()];
        return scopes.map((pair, at): ViewScope => ({ view: pair.view, pane: pair.pane, scope: pair.scope, key: pair.key, rank: countOf(top + at + 1) }));
    }

    private closedSince(): Instant {
        return closedCutoffOf(this.parts.now(), this.parts.closedDays) ?? instant(Number.MAX_SAFE_INTEGER);
    }

    private adopt(attached: readonly ScopePair[], prior: readonly ScopePair[]): void {
        const rows = this.parts.rows;
        for (const pair of attached.filter((one) => kindOfPair(one) === 'session' && !this.pins.has(one.scope))) {
            const was = prior.find((one) => one.view === pair.view && one.pane === pair.pane && one.scope !== pair.scope) ?? null;
            const carry: CarryFrom | null = was === null ? null : { scope: was.scope, pane: kindOfPair(was) === 'session' ? null : was.pane };
            rows?.adopt({ scope: pair.scope, agent: agentOfScope(pair.scope), session: sessionOfScope(pair.scope), pin: { view: pair.view, pane: pair.pane }, carry }, this.parts.now());
        }
    }

    private persist(view: ScopeId, next: readonly ScopePair[], detached: readonly ScopePair[]): void {
        const rows = this.parts.rows;
        if (rows === null) {
            return;
        }
        const now = this.parts.now();
        const gone = (this.restored.get(view) ?? []).filter((pair) => !next.some((one) => samePair(one, pair) === 'same'));
        this.restored.delete(view);
        [...detached, ...gone].filter((one) => kindOfPair(one) === 'session').forEach((pair) => {
            rows.released(pair, now);
            this.touched.delete(pairKey(pair));
            this.closed.set(pairKey(pair), { ...pair, closedAt: now });
        });
        next.filter((one) => kindOfPair(one) === 'session').forEach((pair) => {
            const key = pairKey(pair);
            const last = this.touched.get(key);
            this.closed.delete(key);
            if (last === undefined || now - last >= TOUCH_MS) {
                rows.held(pair, now);
                this.touched.set(key, now);
            }
        });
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
