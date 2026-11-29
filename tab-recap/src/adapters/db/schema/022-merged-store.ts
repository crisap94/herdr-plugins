import type { Migration } from './migration.ts';

const MERGED_STORE = `CREATE TABLE merged_store (
  path         TEXT    NOT NULL PRIMARY KEY CHECK (path <> ''),
  user_version INTEGER NOT NULL CHECK (user_version >= 0),
  rows         INTEGER NOT NULL CHECK (rows >= 0),
  sha256       TEXT    NOT NULL CHECK (length(sha256) = 64),
  at           INTEGER NOT NULL CHECK (at >= 0)
) STRICT, WITHOUT ROWID`;

export const m022: Migration = {
    version: 22,
    name: 'merged-store',
    up: [MERGED_STORE],
};
