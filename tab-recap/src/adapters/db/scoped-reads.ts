import type { Advance, Applied, CurationRun, FailedRun, Fact, HistoryFact, Instant, LastRun, LegacyStories as Stories, Recap, RecordedRun, Story, StoryChange, TaskId, Text, Unknown } from '@stateforge-labs/session-ledger';
import { isUnknownRead, knownOr, type GuardedLedger, type GuardedRecapRecords } from '#src/ports/guarded-reads.ts';
import { scopeKindOf, type ScopeBook, type SessionScopes } from '#src/ports/session-scopes.ts';
import type { SessionShare } from '#src/ports/session-history.ts';
import type { ScopeId, SessionKey } from '#src/recap/domain/ids.ts';
import { composeView, type ComposedView, type ScopedRecap } from '#src/recap/application/scope-view.ts';
import { paneIn } from '#src/engine/scope-book.ts';
import type { Store } from './database.ts';
import { RunAttemptRows, type RunAttempts } from './run-attempts.ts';

type Composing = 'composes' | 'raw';

export class ScopedRecords implements GuardedRecapRecords {
    private readonly inner: GuardedRecapRecords;
    private readonly book: ScopeBook;
    private readonly attempts: RunAttempts;

    constructor(inner: GuardedRecapRecords, book: ScopeBook, attempts: RunAttempts) {
        this.inner = inner;
        this.book = book;
        this.attempts = attempts;
    }

    composing(view: ScopeId): Composing {
        return this.book.active() === 'active' && scopeKindOf(view) === 'view' && this.book.scopesOf(view).length > 0 ? 'composes' : 'raw';
    }

    composed(view: ScopeId): ComposedView | Unknown {
        const own = this.inner.readRecap(view);
        if (isUnknownRead(own)) {
            return own;
        }
        const scoped: ScopedRecap[] = [];
        for (const one of this.book.scopesOf(view)) {
            const recap = this.inner.readRecap(one.scope);
            if (isUnknownRead(recap)) {
                return recap;
            }
            scoped.push({ scope: one.scope, rank: one.rank, panes: new Map([[one.key, one.pane]]), recap, ran: this.ranOf(one.scope) });
        }
        return composeView(view, { recap: own, ran: this.ranOf(view), adopted: this.book.adoptedOf(view).tasks }, scoped);
    }

    private ranOf(scope: ScopeId): Instant | null {
        return knownOr(this.attempts.lastAttemptOf(scope), null);
    }

    taskOf(task: TaskId): TaskId {
        if (this.composing(task.scope) === 'raw') {
            return task;
        }
        const composed = this.composed(task.scope);
        return isUnknownRead(composed) ? task : composed.ids.get(task.key) ?? task;
    }

    keysOf(view: ScopeId): readonly Text[] | null {
        if (this.composing(view) === 'raw') {
            return null;
        }
        const composed = this.composed(view);
        return isUnknownRead(composed) ? null : [...composed.ids.keys()];
    }

    readRecap(view: ScopeId): Recap | null | Unknown {
        if (this.composing(view) === 'raw') {
            return this.inner.readRecap(view);
        }
        const composed = this.composed(view);
        return isUnknownRead(composed) ? composed : composed.recap;
    }

    lastRunOf(view: ScopeId): LastRun | null | Unknown {
        const own = this.inner.lastRunOf(view);
        if (this.composing(view) === 'raw' || isUnknownRead(own)) {
            return own;
        }
        let newest = own;
        for (const one of this.book.scopesOf(view)) {
            const run = this.inner.lastRunOf(one.scope);
            if (isUnknownRead(run)) {
                return run;
            }
            newest = run !== null && (newest === null || run.at > newest.at) ? run : newest;
        }
        return newest;
    }

    beginRun(scope: ScopeId, backend: Text | null, at: Instant): void {
        this.inner.beginRun(scope, backend, at);
    }

    recordRun(run: RecordedRun): void {
        this.inner.recordRun(run);
    }

    failRun(run: FailedRun): void {
        this.inner.failRun(run);
    }

    advance(move: Advance): void {
        this.inner.advance(move);
    }
}

export function scopedRecords(records: GuardedRecapRecords, book: ScopeBook, attempts: RunAttempts): ScopedRecords {
    return records instanceof ScopedRecords ? records : new ScopedRecords(records, book, attempts);
}

export function scopedLedger(ledger: GuardedLedger, records: ScopedRecords, book: ScopeBook): GuardedLedger {
    return {
        openOf: (task: TaskId): readonly Fact[] | Unknown => ledger.openOf(records.taskOf(task)),
        recentlyClosed: (task: TaskId, since: Instant): readonly Fact[] | Unknown => ledger.recentlyClosed(records.taskOf(task), since),
        allOf: (task: TaskId): readonly Fact[] | Unknown => ledger.allOf(records.taskOf(task)),
        keysOf: (view: ScopeId): readonly Text[] | Unknown => records.keysOf(view) ?? ledger.keysOf(view),
        historyOf: (view: ScopeId, pane: SessionKey): readonly HistoryFact[] => {
            const held = book.active() === 'active' ? paneIn(book, view, pane) : null;
            return held === null ? ledger.historyOf(view, pane) : ledger.historyOf(held.scope, held.key);
        },
    };
}

export function scopedStories(stories: Stories, records: ScopedRecords): Stories {
    return {
        read: (view: ScopeId, task: Text): Story | null => {
            const real = records.taskOf({ scope: view, key: task });
            return stories.read(real.scope, real.key);
        },
        keep: (run: CurationRun, change: StoryChange): Applied => stories.keep({ ...run, task: records.taskOf(run.task) }, change),
    };
}

export function scopedStore(store: Store): Store {
    if (store.records instanceof ScopedRecords) {
        return store;
    }
    const records = scopedRecords(store.records, store.scopes, new RunAttemptRows(store.db));
    return { ...store, records, ledger: scopedLedger(store.ledger, records, store.scopes), stories: scopedStories(store.stories, records) };
}

export const taskResolver = (store: Pick<Store, 'records' | 'scopes' | 'db'>): ((task: TaskId) => TaskId) => {
    const records = scopedRecords(store.records, store.scopes, new RunAttemptRows(store.db));
    return (task: TaskId): TaskId => records.taskOf(task);
};

export interface ScopeSettings {
    readonly sessionScopes: SessionScopes;
    readonly sessionShare: SessionShare;
}

export const readsScopes = (settings: ScopeSettings): SessionScopes => (settings.sessionScopes === 'on' && settings.sessionShare === 'on' ? 'on' : 'off');
