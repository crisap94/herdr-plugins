# Proposal: the hook's restore fits what the agent shows whole, and the store is the owner's alone

## Why

When a lane's agent compacts, tab-recap's own hook listener answers Claude Code's and Codex's `SessionStart` (`source`
`compact`) with the session's open facts. Three things make that answer weaker than it looks:

- The restore is cut at the handoff's budget, 16 384 bytes. Claude Code keeps a hook's context whole only up to 10 000
  characters; a longer one is saved to a file and the model sees a 2 000-character preview. A long session, the one that most
  needs its notes back, gets a preview.
- The fitting drops only Now, Next, Done, Links and closed facts. When the open needs and decisions alone are larger than the
  budget, the restore is not shortened: it is empty, and the agent gets nothing.
- `tab-recap.db` is created with the process umask (0644 here) in a folder at 0775, so every user of the machine can read every
  session's ledger.

This is the first of four changes that make the ledger the agent's working memory (the agent then reads it on demand and
proposes changes to tab-recap's own agent); the restore it gets back at a compaction has to be whole first.

## What changes

- The hook's restore is fitted to 9 000 bytes (`HOOK_LIMITS.contextBytes`), below the 10 000 characters a harness shows whole,
  as the `claude-code/` host already does. The handoff keeps its 16 KiB.
- The restore's fitting, after Now, Next, Done, Links and closed facts, drops the oldest needs, decisions and rules as well
  (never the goal) and counts them in its "older notes left out" line, so a large ledger gives its newest notes instead of
  nothing. The handoff's fitting is unchanged: it still refuses as too large rather than drop a need.
- The store, its write-ahead files and its upgrade backups are created owner-only (0600) in an owner-only folder (0700), and
  the daemon puts its state folder back to 0700 when it starts. This lives in `session-ledger-sqlite`, so the `claude-code/`
  host's ledger gets the same.

## Out of scope

- Context on `SessionStart` `clear` and `resume`: at that moment herdr may not have reported the new session yet, and a new
  session scope has had no run, so the answer would be empty or late. Change 3 (`change-feed`) gives the restore with the first
  prompt of a session instead, when both are settled.
- Fact ids in the restore and the agent's tools: change 2 (`agent-recap-tools`).
- The desktop store's read-only archive (0444) and rollback points: the 0700 state folder already keeps other users out.
- Claude Code deny rules for the agent's own Bash and Read tools: documented in change 2.

## Changelog label

`changelog::fixed`.
