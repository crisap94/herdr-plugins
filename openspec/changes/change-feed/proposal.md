# Proposal: the agent is told what changed in its session's ledger, at its next prompt

## Why

The agent of a lane can now read its session's ledger and propose changes to it (change 2), but it only learns the verdict of a
proposal when it asks, and it never learns that the writer closed a fact, that a new need was recorded, or that the operator
answered a need from the column. Two more gaps: after `/clear` or a resume the agent starts with an empty context and tab-recap
stays silent, because at `SessionStart` herdr may not have reported the new session yet and the new session scope has had no run.
By the first prompt both are settled.

## What changes

- Claude's `UserPromptSubmit` hook, installed by `tab-recap hooks install` like the other events (idempotent, removed by
  `uninstall`), answered by the daemon's hook receiver.
- **The change feed**: on a prompt submit of a followed Claude lane, the receiver answers, as context, the verdicts of the
  session's proposals decided since the session's cursor, and the facts of the session's tasks closed (by the writer or by the
  operator) or added or reworded since then, each with its short id. At most 1 500 bytes, with a line counting what was left out;
  nothing at all when nothing changed. Then the cursor moves.
- **The restore on the first prompt**: a `SessionStart` of source `startup`, `clear` or `resume` marks the session's cursor
  "restore pending" (the answer to that `SessionStart` stays empty). The first prompt of that session answers the restore text
  (the compaction restore's fit, 9 000 bytes) of its own facts, or else of the session the pane held before, once, instead of the
  feed. A session with no facts to restore gets nothing.
- Migration `feed_cursor`: one row per session (`since`, `restore`, `at`), forgotten after 30 days.
- Setting `TAB_RECAP_HOOKS_FEED` (`on` | `off`; unset means `on` when `TAB_RECAP_AGENT_TOOLS` is `on`, else `off`), read at each hook.

## Out of scope

- Codex and other harnesses (Claude's `UserPromptSubmit` only).
- The tools, the proposals and their review: change 2 (`agent-recap-tools`); the feed reads them through `Proposals.decidedSince`.
- Context on `SessionStart` for `clear` and `resume`: it stays silent on purpose (hook-restore-fit).
- The eval that decides the defaults: change 4.

## Changelog label

`changelog::added`.
