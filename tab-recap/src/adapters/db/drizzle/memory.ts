import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { compositeKey } from './columns.ts';

export type OutboxIntent = 'retain' | 'delete';
export type OutboxState = 'waiting' | 'failed';
export type DocumentState = 'retained' | 'deleted';

export const memoryOutbox = sqliteTable('memory_outbox', {
    fact: text('fact').notNull(),
    bank: text('bank').notNull(),
    intent: text('intent').notNull().$type<OutboxIntent>(),
    document: text('document'),
    attempts: integer('attempts').notNull().default(0),
    nextAt: integer('next_at').notNull(),
    state: text('state').notNull().$type<OutboxState>(),
    lastError: text('last_error'),
    updatedAt: integer('updated_at').notNull(),
}, compositeKey('fact', 'bank'));

export const memoryDocument = sqliteTable('memory_document', {
    fact: text('fact').notNull(),
    bank: text('bank').notNull(),
    state: text('state').notNull().$type<DocumentState>(),
    updatedAt: integer('updated_at').notNull(),
}, compositeKey('fact', 'bank'));
