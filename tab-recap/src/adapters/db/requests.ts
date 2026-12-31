import type { Database } from 'bun:sqlite';
import { and, eq } from 'drizzle-orm';
import type { HandoffId, ScopeId } from '#src/recap/domain/ids.ts';
import type { CompactAsk, HandoffAsk, RequestPort, Visibility, VisibilityAsk, Withdrawal } from '#src/ports/requests.ts';
import type { HandoffSource } from '#src/recap/domain/handoff-source.ts';
import { instant, type Instant } from '@stateforge-labs/session-ledger';
import { handoffBytesOf, handoffIdOf } from './handoff-ids.ts';
import { ids } from './uuid7.ts';
import { request as requestTable } from './drizzle/index.ts';
import { ormOf, type Orm } from './orm.ts';

const ORIGIN_DEFAULT = 'operator';

const HIDDEN_WORD: Readonly<Record<Visibility, string>> = { toggle: 'toggle', hidden: 'hide', shown: 'show' };

const systemClock = (): Instant => instant(Date.now());

function closedAtOf(source: HandoffSource): Instant | null {
    return source.kind === 'live' ? null : source.closedAt;
}

export class RequestsStore implements RequestPort {
    private readonly now: () => Instant;
    private readonly orm: Orm;

    constructor(db: Database, now: () => Instant = systemClock) {
        this.now = now;
        this.orm = ormOf(db);
    }

    request(tab: ScopeId): void {
        this.orm.insert(requestTable).values({ id: ids.next(), at: this.now(), kind: 'refresh', target: tab, origin: ORIGIN_DEFAULT, refreshFirst: 0 }).run();
    }

    requestVisibility(request: VisibilityAsk): void {
        this.orm.insert(requestTable).values({ id: ids.next(), at: this.now(), kind: 'visibility', target: request.target, hidden: HIDDEN_WORD[request.visibility], origin: ORIGIN_DEFAULT, refreshFirst: 0 }).run();
    }

    requestCompact(request: CompactAsk): void {
        this.orm.insert(requestTable).values({ id: ids.next(), at: this.now(), kind: 'compact', target: request.tab, pane: request.pane, note: request.note, origin: request.origin ?? ORIGIN_DEFAULT, answer: request.answer ?? null, refreshFirst: 0 }).run();
    }

    requestCurate(tab: ScopeId): void {
        this.orm.insert(requestTable).values({ id: ids.next(), at: this.now(), kind: 'curate', target: tab, origin: ORIGIN_DEFAULT, refreshFirst: 0 }).run();
    }

    requestHandoff(request: HandoffAsk): HandoffId {
        const id = ids.next();
        this.orm.insert(requestTable).values({
            id, at: this.now(), kind: 'handoff', target: request.tab, pane: request.pane, toPane: request.toPane, note: request.note, origin: ORIGIN_DEFAULT,
            refreshFirst: request.refresh === 'refresh-first' ? 1 : 0, closedAt: closedAtOf(request.source), answer: request.answer ?? null,
        }).run();
        return handoffIdOf(id);
    }

    withdrawHandoff(id: HandoffId): Withdrawal {
        const key = handoffBytesOf(id);
        const removed = key !== null && this.orm.delete(requestTable).where(and(eq(requestTable.kind, 'handoff'), eq(requestTable.id, key))).returning({ id: requestTable.id }).all().length > 0;
        return removed ? 'withdrawn' : 'not-found';
    }
}
