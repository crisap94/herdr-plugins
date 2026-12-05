import type { Migration } from './migration.ts';

const PROPOSAL = `CREATE TABLE proposal (
  id             BLOB    NOT NULL PRIMARY KEY CHECK (length(id) = 16),
  scope          TEXT    NOT NULL REFERENCES tab(id) ON DELETE CASCADE,
  view           TEXT    NOT NULL,
  task           TEXT    NOT NULL,
  session        TEXT    NOT NULL,
  pane           TEXT    NOT NULL,
  key            TEXT    NOT NULL,
  kind           TEXT    NOT NULL CHECK (kind IN ('close', 'add')),
  fact_id        BLOB    CHECK (fact_id IS NULL OR length(fact_id) = 16),
  payload        TEXT    NOT NULL CHECK (json_valid(payload)),
  argument       TEXT    NOT NULL,
  parent_id      BLOB    REFERENCES proposal(id) ON DELETE CASCADE CHECK (parent_id IS NULL OR length(parent_id) = 16),
  round          INTEGER NOT NULL CHECK (round >= 1),
  verdict        TEXT    NOT NULL DEFAULT 'pending' CHECK (verdict IN ('pending', 'accepted', 'rejected', 'asked')),
  reason         TEXT,
  applied_fact   BLOB    CHECK (applied_fact IS NULL OR length(applied_fact) = 16),
  backend        TEXT,
  cost_micro_usd INTEGER NOT NULL DEFAULT 0 CHECK (cost_micro_usd >= 0),
  took_ms        INTEGER CHECK (took_ms IS NULL OR took_ms >= 0),
  retried        INTEGER NOT NULL DEFAULT 0 CHECK (retried IN (0, 1)),
  created_at     INTEGER NOT NULL,
  decided_at     INTEGER,
  CHECK ((verdict = 'pending') = (decided_at IS NULL))
) STRICT, WITHOUT ROWID`;

export const m024: Migration = {
    version: 24,
    name: 'proposals',
    up: [
        PROPOSAL,
        'CREATE INDEX proposal_by_session ON proposal(scope, session, created_at)',
        "CREATE INDEX proposal_pending ON proposal(created_at) WHERE verdict = 'pending'",
        'CREATE INDEX proposal_by_parent ON proposal(parent_id) WHERE parent_id IS NOT NULL',
    ],
};
