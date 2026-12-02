import { blob, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { ScopeId, SessionKey } from '#src/recap/domain/ids.ts';
import { compositeKey } from './columns.ts';
import { BLOB_MODE } from './constants.ts';

export const sessionScope = sqliteTable('session_scope', {
    scopeId: text('scope_id').primaryKey().notNull().$type<ScopeId>(),
    agent: text('agent').notNull(),
    session: text('session').notNull(),
    pinnedTab: text('pinned_tab').notNull().$type<ScopeId>(),
    pinnedPane: text('pinned_pane').notNull().$type<SessionKey>(),
    adoptedRun: blob('adopted_run', { mode: BLOB_MODE }).$type<Uint8Array>(),
    at: integer('at').notNull(),
});

export const scopeLane = sqliteTable('scope_lane', {
    viewTab: text('view_tab').notNull().$type<ScopeId>(),
    pane: text('pane').notNull().$type<SessionKey>(),
    scopeId: text('scope_id').notNull().$type<ScopeId>(),
    firstSeen: integer('first_seen').notNull(),
    lastSeen: integer('last_seen').notNull(),
    closedAt: integer('closed_at'),
}, compositeKey('viewTab', 'pane', 'scopeId'));

export const sessionOrigin = sqliteTable('session_origin', {
    scopeId: text('scope_id').notNull().$type<ScopeId>(),
    transcriptId: blob('transcript_id', { mode: BLOB_MODE }).$type<Uint8Array>().notNull(),
    rank: integer('rank').notNull(),
    kind: text('kind').notNull(),
}, compositeKey('scopeId', 'transcriptId'));

export const originShadow = sqliteTable('origin_shadow', {
    scopeId: text('scope_id').notNull().$type<ScopeId>(),
    factId: blob('fact_id', { mode: BLOB_MODE }).$type<Uint8Array>().notNull(),
}, compositeKey('scopeId', 'factId'));

export const adoptedFact = sqliteTable('adopted_fact', {
    toFact: blob('to_fact', { mode: BLOB_MODE }).$type<Uint8Array>().primaryKey().notNull(),
    fromFact: blob('from_fact', { mode: BLOB_MODE }).$type<Uint8Array>().notNull(),
    scopeId: text('scope_id').notNull().$type<ScopeId>(),
});
