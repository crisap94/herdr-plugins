import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { SessionId } from '#src/recap/domain/ids.ts';

export const feedCursor = sqliteTable('feed_cursor', {
    session: text('session').primaryKey().notNull().$type<SessionId>(),
    since: integer('since').notNull(),
    restore: text('restore').notNull().$type<'pending' | 'done'>(),
    at: integer('at').notNull(),
});
