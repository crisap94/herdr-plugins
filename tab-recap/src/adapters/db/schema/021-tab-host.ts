import type { Migration } from './migration.ts';

const TAB_HOST = `CREATE TABLE tab_host (
  tab_id TEXT NOT NULL PRIMARY KEY REFERENCES tab(id) ON DELETE CASCADE,
  host   TEXT NOT NULL CHECK (host IN ('terminal', 'desktop'))
) STRICT, WITHOUT ROWID`;

export const m021: Migration = {
    version: 21,
    name: 'tab-host',
    up: [TAB_HOST],
};
