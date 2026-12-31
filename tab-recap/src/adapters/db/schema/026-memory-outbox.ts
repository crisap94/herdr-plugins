import type { Migration } from './migration.ts';

const MEMORY_OUTBOX = `CREATE TABLE memory_outbox (
  fact        TEXT    NOT NULL,
  bank        TEXT    NOT NULL,
  intent      TEXT    NOT NULL CHECK (intent IN ('retain', 'delete')),
  document    TEXT,
  attempts    INTEGER NOT NULL DEFAULT 0,
  next_at     INTEGER NOT NULL,
  state       TEXT    NOT NULL CHECK (state IN ('waiting', 'failed')),
  last_error  TEXT,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (fact, bank)
) STRICT, WITHOUT ROWID`;

const MEMORY_DOCUMENT = `CREATE TABLE memory_document (
  fact        TEXT    NOT NULL,
  bank        TEXT    NOT NULL,
  state       TEXT    NOT NULL CHECK (state IN ('retained', 'deleted')),
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (fact, bank)
) STRICT, WITHOUT ROWID`;

export const m026: Migration = {
    version: 26,
    name: 'memory-outbox',
    up: [
        MEMORY_OUTBOX,
        'CREATE INDEX memory_outbox_by_state_next ON memory_outbox(state, next_at)',
        MEMORY_DOCUMENT,
    ],
};
