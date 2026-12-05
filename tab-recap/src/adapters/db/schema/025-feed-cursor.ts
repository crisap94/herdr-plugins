import type { Migration } from './migration.ts';

const FEED_CURSOR = `CREATE TABLE feed_cursor (
  session TEXT    NOT NULL PRIMARY KEY,
  since   INTEGER NOT NULL,
  restore TEXT    NOT NULL CHECK (restore IN ('pending', 'done')),
  at      INTEGER NOT NULL
) STRICT, WITHOUT ROWID`;

export const m025: Migration = {
    version: 25,
    name: 'feed-cursor',
    up: [FEED_CURSOR, 'CREATE INDEX feed_cursor_by_at ON feed_cursor(at)'],
};
