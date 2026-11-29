import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const mergedStore = sqliteTable('merged_store', {
    path: text('path').primaryKey().notNull(),
    userVersion: integer('user_version').notNull(),
    rows: integer('rows').notNull(),
    sha256: text('sha256').notNull(),
    at: integer('at').notNull(),
});
