import { blob, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { Count, Instant, Text } from '@stateforge-labs/session-ledger';
import type { ProposalKind, ProposalStanding } from '#src/ports/proposal-rows.ts';
import type { ScopeId, SessionId, SessionKey } from '#src/recap/domain/ids.ts';
import { BLOB_MODE } from './constants.ts';

export const proposal = sqliteTable('proposal', {
    id: blob('id', { mode: BLOB_MODE }).$type<Uint8Array>().primaryKey().notNull(),
    scope: text('scope').$type<ScopeId>().notNull(),
    view: text('view').$type<ScopeId>().notNull(),
    task: text('task').$type<Text>().notNull(),
    session: text('session').$type<SessionId>().notNull(),
    pane: text('pane').$type<SessionKey>().notNull(),
    key: text('key').$type<SessionKey>().notNull(),
    kind: text('kind').$type<ProposalKind>().notNull(),
    factId: blob('fact_id', { mode: BLOB_MODE }).$type<Uint8Array>(),
    payload: text('payload').$type<Text>().notNull(),
    argument: text('argument').$type<Text>().notNull(),
    parentId: blob('parent_id', { mode: BLOB_MODE }).$type<Uint8Array>(),
    round: integer('round').$type<Count>().notNull(),
    verdict: text('verdict').$type<ProposalStanding>().notNull(),
    reason: text('reason').$type<Text>(),
    appliedFact: blob('applied_fact', { mode: BLOB_MODE }).$type<Uint8Array>(),
    backend: text('backend').$type<Text>(),
    costMicroUsd: integer('cost_micro_usd').notNull(),
    tookMs: integer('took_ms'),
    retried: integer('retried').notNull(),
    createdAt: integer('created_at').$type<Instant>().notNull(),
    decidedAt: integer('decided_at').$type<Instant>(),
});

export interface StoredProposal {
    readonly id: Uint8Array;
    readonly scope: ScopeId;
    readonly view: ScopeId;
    readonly task: Text;
    readonly session: SessionId;
    readonly pane: SessionKey;
    readonly key: SessionKey;
    readonly kind: ProposalKind;
    readonly factId: Uint8Array | null;
    readonly payload: Text;
    readonly argument: Text;
    readonly parentId: Uint8Array | null;
    readonly round: Count;
    readonly verdict: ProposalStanding;
    readonly reason: Text | null;
    readonly appliedFact: Uint8Array | null;
    readonly createdAt: Instant;
    readonly decidedAt: Instant | null;
}
