import { countOf, instant, recapRunningOf, textOf, usdOf, type Count, type Instant, type Recap, type RecapTask, type SessionCursor, type TaskId, type Text } from '@stateforge-labs/session-ledger';
import type { ScopeId, SessionKey } from '#src/recap/domain/ids.ts';
import type { SessionHistory, SharedLane } from '#src/ports/session-history.ts';
import type { ScopeBook } from '#src/ports/session-scopes.ts';

export interface ScopedRecap {
    readonly scope: ScopeId;
    readonly rank: Count;
    readonly panes: ReadonlyMap<SessionKey, SessionKey>;
    readonly recap: Recap | null;
    readonly ran: Instant | null;
}

export interface OwnRecap {
    readonly recap: Recap | null;
    readonly ran: Instant | null;
    readonly adopted?: ReadonlySet<Text>;
}

export interface ComposedView {
    readonly recap: Recap | null;
    readonly ids: ReadonlyMap<Text, TaskId>;
}

interface Part {
    readonly scope: ScopeId;
    readonly rank: Count;
    readonly panes: ReadonlyMap<SessionKey, SessionKey>;
    readonly recap: Recap;
    readonly ran: Instant | null;
}

const OWN_RANK = countOf(0);

type Ordering = -1 | 0 | 1;

interface ComposedTasks {
    readonly tasks: readonly RecapTask[];
    readonly ids: ReadonlyMap<Text, TaskId>;
}

const NOT_YET = instant(Number.MAX_SAFE_INTEGER);

const ranAt = (part: Part): Instant => part.ran ?? part.recap.at ?? NOT_YET;

function byNewest(a: Part, b: Part): Ordering {
    if (ranAt(a) === ranAt(b)) {
        return 0;
    }
    return ranAt(a) > ranAt(b) ? -1 : 1;
}

const identityOf = (view: ScopeId, recap: Recap | null): ComposedView => ({ recap, ids: new Map((recap?.tasks ?? []).map((task) => [task.id, { scope: view, key: task.id }])) });

const paneOf = (part: Part, key: SessionKey): SessionKey => part.panes.get(key) ?? key;

const newestFirst = (parts: readonly Part[]): readonly Part[] => parts.toSorted(byNewest);

function tasksOf(parts: readonly Part[]): ComposedTasks {
    const single = parts.filter((part) => part.recap.tasks.length > 0).length <= 1;
    const ids = new Map<Text, TaskId>();
    const tasks = parts.flatMap((part) => part.recap.tasks.map((task): RecapTask => {
        const id = single ? task.id : textOf(`${part.rank}.${task.id}`);
        ids.set(id, { scope: part.scope, key: task.id });
        return { ...task, id, sessions: [...new Set(task.sessions.map((key) => paneOf(part, key)))] };
    }));
    return { tasks, ids };
}

function sessionsOf(parts: readonly Part[]): readonly SessionCursor[] {
    const seen = new Set<SessionKey>();
    return parts.flatMap((part) => part.recap.sessions.flatMap((session): SessionCursor[] => {
        const key = paneOf(part, session.key);
        if (seen.has(key)) {
            return [];
        }
        seen.add(key);
        return [{ ...session, key }];
    }));
}

function mergedOf(view: ScopeId, parts: readonly Part[]): ComposedView {
    const { tasks, ids } = tasksOf(parts);
    const last = newestFirst(parts)[0]?.recap;
    const ats = parts.flatMap((part) => (part.recap.at === null ? [] : [part.recap.at]));
    const first = parts[0]?.recap;
    const recap: Recap = {
        scope: view,
        sessions: sessionsOf(parts),
        tasks,
        at: ats.length === 0 ? null : instant(Math.max(...ats)),
        running: recapRunningOf(parts.some((part) => part.recap.running)),
        backend: last?.backend ?? null,
        error: last?.error ?? null,
        costUsd: usdOf(parts.reduce((sum, part) => sum + part.recap.costUsd, 0)),
        language: first?.language ?? textOf('en'),
    };
    return { recap, ids };
}

export function composeView(view: ScopeId, own: OwnRecap, scoped: readonly ScopedRecap[]): ComposedView {
    if (scoped.length === 0) {
        return identityOf(view, own.recap);
    }
    const parts: Part[] = scoped.flatMap((one) => (one.recap === null ? [] : [{ scope: one.scope, rank: one.rank, panes: one.panes, recap: one.recap, ran: one.ran }]));
    if (own.recap !== null) {
        const adopted = own.adopted ?? new Set<Text>();
        parts.push({ scope: view, rank: OWN_RANK, panes: new Map(), recap: { ...own.recap, tasks: own.recap.tasks.filter((task) => !adopted.has(task.id)) }, ran: own.ran });
    }
    return parts.length === 0 ? identityOf(view, own.recap) : mergedOf(view, parts);
}

export const withoutAdopted = (lanes: readonly SharedLane[], adopted: ReadonlySet<ScopeId>): readonly SharedLane[] =>
    adopted.size === 0 ? lanes : lanes.flatMap((lane) => { const origins = lane.origins.filter((origin) => !adopted.has(origin.tab)); return origins.length === 0 ? [] : [{ ...lane, origins }]; });

export const adoptedHistory = (inner: SessionHistory, book: Pick<ScopeBook, 'adoptedOf'>): SessionHistory => ({
    sharedFor: (view: ScopeId, panes: readonly SessionKey[]): readonly SharedLane[] => withoutAdopted(inner.sharedFor(view, panes), book.adoptedOf(view).origins),
});
