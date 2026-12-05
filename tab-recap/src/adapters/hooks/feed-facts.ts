import { byteBudgetOf, CLOSED_SHOWN_MS, countOf, instant, isUnknown, restoreTextOf, textOf, type Clock, type Fact, type RestoreFacts, type Text, type Unknown } from '@stateforge-labs/session-ledger';
import type { AgentCaller } from '#src/ports/agent-tools.ts';
import type { FeedFacts, FeedRestore, PaneScopes } from '#src/ports/change-feed.ts';
import type { GuardedLedger, GuardedRecapRecords } from '#src/ports/guarded-reads.ts';
import { scopeKindOf, sessionKeyOfId, sessionOfScope } from '#src/ports/session-scopes.ts';
import { restoreIdsOf } from '#src/recap/application/agent-restore-ids.ts';
import type { Enabled } from '#src/recap/domain/board.ts';
import { FORBIDDEN_PATTERNS } from '#src/recap/domain/forbidden-words.ts';
import type { ScopeId, SessionKey } from '#src/recap/domain/ids.ts';
import { HOOK_LIMITS } from '#src/wire/hooks/contract.ts';

export interface FeedStore {
    readonly records: Pick<GuardedRecapRecords, 'readRecap' | 'lastRunOf'>;
    readonly ledger: Pick<GuardedLedger, 'allOf' | 'openOf' | 'recentlyClosed'>;
    readonly paneScopes: PaneScopes;
    readonly clock: Clock;
    readonly agentTools: () => Enabled;
}

interface Held {
    readonly scope: ScopeId;
    readonly key: SessionKey;
}

const NOTHING: Text = textOf('');

export class StoreFeedFacts implements FeedFacts, FeedRestore {
    private readonly store: FeedStore;

    constructor(store: FeedStore) {
        this.store = store;
    }

    of(caller: AgentCaller): readonly Fact[] | Unknown {
        const keys = this.tasksOf(caller.scope, caller.key);
        if (isUnknown(keys)) {
            return keys;
        }
        const facts: Fact[] = [];
        for (const key of keys) {
            const task = this.store.ledger.allOf({ scope: caller.scope, key });
            if (isUnknown(task)) {
                return task;
            }
            facts.push(...task);
        }
        return facts;
    }

    restored(caller: AgentCaller): Text {
        for (const held of this.heldBefore(caller)) {
            const text = this.textOf(held);
            if (text !== '') {
                return text;
            }
        }
        return NOTHING;
    }

    private heldBefore(caller: AgentCaller): readonly Held[] {
        const earlier = this.store.paneScopes.before(caller.view, caller.pane, caller.scope).filter((scope) => scopeKindOf(scope) === 'session');
        return [{ scope: caller.scope, key: caller.key }, ...earlier.map((scope): Held => ({ scope, key: sessionKeyOfId(sessionOfScope(scope)) }))];
    }

    private tasksOf(scope: ScopeId, key: SessionKey): readonly Text[] | Unknown {
        const recap = this.store.records.readRecap(scope);
        if (recap === null || isUnknown(recap)) {
            return recap === null ? [] : recap;
        }
        return recap.tasks.filter((task) => task.sessions.includes(key)).map((task) => task.id);
    }

    private textOf(held: Held): Text {
        const keys = this.tasksOf(held.scope, held.key);
        const last = this.store.records.lastRunOf(held.scope);
        if (isUnknown(keys) || last === null || isUnknown(last)) {
            return NOTHING;
        }
        const at = this.store.clock.now();
        const open: Fact[] = [];
        const closed: Fact[] = [];
        for (const key of keys) {
            const opened = this.store.ledger.openOf({ scope: held.scope, key });
            const shut = this.store.ledger.recentlyClosed({ scope: held.scope, key }, instant(at - CLOSED_SHOWN_MS));
            if (isUnknown(opened) || isUnknown(shut)) {
                return NOTHING;
            }
            open.push(...opened);
            closed.push(...shut);
        }
        if (open.length === 0 && closed.length === 0) {
            return NOTHING;
        }
        const facts: RestoreFacts = { at, lastRun: last, open, closed };
        return restoreTextOf(facts, byteBudgetOf(countOf(HOOK_LIMITS.contextBytes)), FORBIDDEN_PATTERNS, this.store.agentTools() ? restoreIdsOf(facts) : null);
    }
}
