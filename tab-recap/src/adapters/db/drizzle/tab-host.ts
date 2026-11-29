import { sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { ScopeId } from '#src/recap/domain/ids.ts';

export const tabHost = sqliteTable('tab_host', {
    tabId: text('tab_id').primaryKey().notNull().$type<ScopeId>(),
    host: text('host').notNull(),
});
