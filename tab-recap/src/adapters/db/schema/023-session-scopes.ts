import type { Migration } from './migration.ts';

const SESSION_SCOPE = `CREATE TABLE session_scope (
  scope_id    TEXT    NOT NULL PRIMARY KEY REFERENCES tab(id) ON DELETE CASCADE,
  agent       TEXT    NOT NULL,
  session     TEXT    NOT NULL,
  pinned_tab  TEXT    NOT NULL,
  pinned_pane TEXT    NOT NULL,
  adopted_run BLOB    CHECK (adopted_run IS NULL OR length(adopted_run) = 16),
  at          INTEGER NOT NULL,
  UNIQUE (agent, session)
) STRICT, WITHOUT ROWID`;

const SCOPE_LANE = `CREATE TABLE scope_lane (
  view_tab   TEXT    NOT NULL REFERENCES tab(id) ON DELETE CASCADE,
  pane       TEXT    NOT NULL,
  scope_id   TEXT    NOT NULL REFERENCES tab(id) ON DELETE CASCADE,
  first_seen INTEGER NOT NULL,
  last_seen  INTEGER NOT NULL,
  closed_at  INTEGER,
  PRIMARY KEY (view_tab, pane, scope_id)
) STRICT, WITHOUT ROWID`;

const SESSION_ORIGIN = `CREATE TABLE session_origin (
  scope_id      TEXT    NOT NULL REFERENCES session_scope(scope_id) ON DELETE CASCADE,
  transcript_id BLOB    NOT NULL REFERENCES transcript(id) ON DELETE CASCADE,
  rank          INTEGER NOT NULL,
  kind          TEXT    NOT NULL CHECK (kind IN ('union', 'carry')),
  PRIMARY KEY (scope_id, transcript_id)
) STRICT, WITHOUT ROWID`;

const ORIGIN_SHADOW = `CREATE TABLE origin_shadow (
  scope_id TEXT NOT NULL REFERENCES session_scope(scope_id) ON DELETE CASCADE,
  fact_id  BLOB NOT NULL REFERENCES fact(id) ON DELETE CASCADE,
  PRIMARY KEY (scope_id, fact_id)
) STRICT, WITHOUT ROWID`;

const ADOPTED_FACT = `CREATE TABLE adopted_fact (
  to_fact   BLOB NOT NULL PRIMARY KEY REFERENCES fact(id) ON DELETE CASCADE,
  from_fact BLOB NOT NULL CHECK (length(from_fact) = 16),
  scope_id  TEXT NOT NULL REFERENCES session_scope(scope_id) ON DELETE CASCADE
) STRICT, WITHOUT ROWID`;

export const m023: Migration = {
    version: 23,
    name: 'session-scopes',
    up: [
        SESSION_SCOPE,
        SCOPE_LANE,
        'CREATE INDEX scope_lane_by_scope ON scope_lane(scope_id)',
        SESSION_ORIGIN,
        'CREATE INDEX session_origin_by_transcript ON session_origin(transcript_id)',
        ORIGIN_SHADOW,
        'CREATE INDEX origin_shadow_by_fact ON origin_shadow(fact_id)',
        ADOPTED_FACT,
        'CREATE INDEX adopted_fact_by_scope ON adopted_fact(scope_id)',
        'CREATE INDEX adopted_fact_by_from ON adopted_fact(from_fact)',
        'CREATE INDEX transcript_by_source ON transcript(agent, source)',
    ],
};
