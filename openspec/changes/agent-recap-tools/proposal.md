# Proposal: the lane's agent reads its session's ledger and proposes changes to it

## Why

A long Claude session forgets what was decided and what is left as its context compacts. tab-recap already keeps that as a
ledger of facts per session, but the agent can only get it back at a compaction, cannot look anything up, and cannot help keep
it true. The owner wants the agent to use the ledger as the memory of its session and its work, and to talk with tab-recap's own
agent to close what is settled and add what is missing: the agent proposes and argues, it never writes.

## What changes

- **Agent tools** for Claude Code, through a stdio MCP **agent relay** rendered into the state folder and registered by
  `tab-recap mcp install` (`claude mcp add -s user`): `recap_open`, `recap_search`, `recap_propose_close`,
  `recap_propose_add`, `recap_proposals`. No tool takes a session, tab, scope or task: the daemon resolves the **agent caller**
  from the relay's environment (`HERDR_PANE_ID`, checked against `CLAUDE_CODE_SESSION_ID` when present) and herdr's board.
- `/agent/mcp` on the existing hook socket (owner-only, loopback admission), routed before the hook library as
  `/pre-compact/claude` is. No operator token, no route that types into a lane.
- **Proposals** judged by a new GPT model job, the **proposal review**, against the task's facts and the lane's last turns.
  An accepted proposal is applied by the plugin through the ledger's gates; a rejected or asked one answers why, and the agent
  may reply with a new round (at most 3). The tool waits up to 45 s for the verdict, else answers pending.
- Short fact ids (`#` + 6+ hex) in the restore text and the tool answers; the restore ends with one line naming the tools.
- Migration 024: the `proposal` table. Settings `TAB_RECAP_AGENT_TOOLS` (default `off` until the eval of change 4) and
  `TAB_RECAP_REVIEW_BY` / `_MODEL` / `_EFFORT` (default: the curator's).
- Nouns in `CONTEXT.md`: Agent caller, Agent relay, Proposal, Proposal review, Verdict.

## Out of scope

- Codex and other harnesses (after a probe of their MCP environment).
- The change feed on `UserPromptSubmit` and the restore on the first prompt after `/clear` or a resume: change 3.
- The eval that decides the defaults: change 4.
- Any route by which an agent writes a fact directly.

## Changelog label

`changelog::added`.
