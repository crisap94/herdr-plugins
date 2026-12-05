import type { Database } from 'bun:sqlite';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { must, textOf, type FactId, type Text } from '@stateforge-labs/session-ledger';
import { writeTransaction } from '@stateforge-labs/session-ledger-sqlite/unstable/connection.ts';
import type { Decision, NewProposal, ProposalRow, ProposalRows } from '#src/ports/proposal-rows.ts';
import type { ScopeId, SessionId } from '#src/recap/domain/ids.ts';
import { parseFactId } from '#src/recap/domain/run-ids.ts';
import { uncheckedTypeId } from '#src/recap/domain/type-id.ts';
import { proposal, type StoredProposal } from './drizzle/index.ts';
import { ormOf, type Orm } from './orm.ts';
import { idOf, typeIdOf } from './typeid.ts';
import { ids } from './uuid7.ts';

const MICRO = 1_000_000;

const hexOfId = (id: Uint8Array): Text => textOf(Buffer.from(id).toString('hex'));

const idOfHex = (hex: Text): Uint8Array | null => (/^[0-9a-f]{32}$/u.test(hex) ? Uint8Array.from(Buffer.from(hex, 'hex')) : null);

const factBytes = (fact: FactId): Uint8Array => {
    const bytes = idOf('fact', uncheckedTypeId(fact));
    if (bytes === null) {
        throw new RangeError(`${fact} is not a fact id`);
    }
    return bytes;
};

const factOfBytes = (bytes: Uint8Array | null): FactId | null => (bytes === null ? null : must(parseFactId(typeIdOf('fact', bytes))));

function rowOf(stored: StoredProposal): ProposalRow {
    return {
        id: hexOfId(stored.id), scope: stored.scope, view: stored.view, session: stored.session, pane: stored.pane, key: stored.key,
        task: stored.task, kind: stored.kind, fact: factOfBytes(stored.factId), payload: stored.payload, argument: stored.argument,
        parent: stored.parentId === null ? null : hexOfId(stored.parentId), round: stored.round, at: stored.createdAt,
        verdict: stored.verdict, reason: stored.reason, applied: factOfBytes(stored.appliedFact), decidedAt: stored.decidedAt,
    };
}

export class ProposalRowsRepository implements ProposalRows {
    private readonly db: Database;
    private readonly orm: Orm;

    constructor(db: Database) {
        this.db = db;
        this.orm = ormOf(db);
    }

    open(draft: NewProposal): ProposalRow {
        const id = ids.next();
        writeTransaction(this.db, () => {
            this.orm.insert(proposal).values({
                id, scope: draft.scope, view: draft.view, task: draft.task, session: draft.session, pane: draft.pane, key: draft.key, kind: draft.kind,
                factId: draft.fact === null ? null : factBytes(draft.fact), payload: draft.payload, argument: draft.argument,
                parentId: draft.parent === null ? null : idOfHex(draft.parent), round: draft.round, verdict: 'pending', costMicroUsd: 0, retried: 0, createdAt: draft.at,
            }).run();
        });
        return { ...draft, id: hexOfId(id), verdict: 'pending', reason: null, applied: null, decidedAt: null };
    }

    byId(id: Text): ProposalRow | null {
        const bytes = idOfHex(id);
        const stored = bytes === null ? undefined : this.orm.select().from(proposal).where(eq(proposal.id, bytes)).get();
        return stored === undefined ? null : rowOf(stored);
    }

    ofSession(scope: ScopeId, session: SessionId): readonly ProposalRow[] {
        return this.orm.select().from(proposal).where(and(eq(proposal.scope, scope), eq(proposal.session, session))).orderBy(asc(proposal.createdAt), asc(proposal.id)).all().map(rowOf);
    }

    pending(): readonly ProposalRow[] {
        return this.orm.select().from(proposal).where(isNull(proposal.decidedAt)).orderBy(asc(proposal.createdAt), asc(proposal.id)).all().map(rowOf);
    }

    decide(id: Text, decision: Decision): void {
        const bytes = idOfHex(id);
        if (bytes === null) {
            return;
        }
        writeTransaction(this.db, () => {
            this.orm.update(proposal).set({
                verdict: decision.verdict, reason: decision.reason, appliedFact: decision.applied === null ? null : factBytes(decision.applied), backend: decision.backend,
                costMicroUsd: Math.max(0, Math.round(decision.costUsd * MICRO)), tookMs: decision.took, retried: decision.retried === 'retried' ? 1 : 0, decidedAt: decision.at,
            }).where(and(eq(proposal.id, bytes), isNull(proposal.decidedAt))).run();
        });
    }

    settle(id: Text, work: () => Decision): Decision {
        return writeTransaction(this.db, () => {
            const decision = work();
            this.decide(id, decision);
            return decision;
        });
    }

    drop(id: Text): void {
        const bytes = idOfHex(id);
        if (bytes === null) {
            return;
        }
        writeTransaction(this.db, () => { this.orm.delete(proposal).where(and(eq(proposal.id, bytes), isNull(proposal.decidedAt))).run(); });
    }
}
