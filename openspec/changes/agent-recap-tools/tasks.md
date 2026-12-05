# Tasks: the lane's agent reads its session's ledger and proposes changes to it

Paths are under `tab-recap/`. Groups A, B and C are built in parallel against `src/wire/agent/contract.ts` and
`src/ports/agent-tools.ts` (group 0); each runs its own tests while building and the full gates before handing back. No test
makes a model call or runs a real `claude`, `codex` or `opencode` process.

## 0. Contracts

- [x] 0.1 This change; `src/wire/agent/contract.ts`; `src/ports/agent-tools.ts`; the five nouns in `CONTEXT.md`.

## A. Relay and install

- [x] A.1 `src/adapters/agent/relay-script.ts`: renders the relay (design D3). Verify: the rendered relay, loaded in-process with
      fake stdin/stdout and a fake socket server, answers `initialize`, `ping`, `tools/list`, `tools/call`, ignores
      notifications, and turns a dead socket into a tool error.
- [x] A.2 `bin/commands/mcp.ts` (`install`, `uninstall`), in `COMMAND_TABLE`/`COMMAND_SLOTS`; registers through a command seam
      (`claude mcp add -s user` / `claude mcp remove -s user`), fake in tests. Exit codes 0/1/2/3 as `hooks`.
- [x] A.3 Slot key `TAB_RECAP_AGENT_TOOLS` (default `off`) in `src/daemon/slots.ts`, `slot-table.ts`, `settings.ts`,
      `config.example.env`; README, GUIDE, REFERENCE (incl. Claude Code deny rules for the state folder).
- [x] A.4 Gates pass.

## B. Caller, route, read tools, ids

- [x] B.1 `src/adapters/agent/callers.ts` (`AgentCallers`, design D1). Verify e2e: two lanes in two panes; a nested session id in
      one pane is `session-mismatch`; after a pane switches session the old id still resolves to the pane's current session; no
      session id resolves `sessionChecked: false`.
- [x] B.2 `/agent/mcp` in `src/adapters/hooks/endpoint.ts`, started by the hook slot only when `TAB_RECAP_AGENT_TOOLS` is on;
      `src/recap/application/agent-tools.ts` dispatches tools to `AgentLedger` and `Proposals`.
- [x] B.3 `recap_open`, `recap_search` answers (≤ 9 000 bytes), short ids (design D7), `AgentLedger` adapter; the restore's ids
      option and closing line (handoff bytes unchanged). Verify e2e over the route: A cannot see B's facts; tool schemas carry no
      identity field; an unknown and a foreign short id answer the same.
- [x] B.4 Gates pass.

## C. Proposals and their review

- [x] C.1 Migration `024-proposals.ts` and its repository (Drizzle builders, `writeTransaction`).
- [x] C.2 `src/recap/domain/proposal.ts` (pure rules: limits, rounds, sections, refusals) and
      `src/recap/application/proposal-review.ts` (input XML + DTD, answer check, one retry, apply through the gates, republish);
      `Proposals` adapter with the 45 s wait (design D4–D6); `TAB_RECAP_REVIEW_BY/_MODEL/_EFFORT`.
- [x] C.3 Verify e2e with a fake harness scripting verdicts: accept applies and redraws; reject returns the reason; asked then a
      reply round; a gate refusal is rejected; a fourth round is refused; a sixth pending is refused; past the wait → pending,
      then listed decided.
- [x] C.4 Gates pass.

## D. Join

- [ ] D.1 Wire B's dispatch to C's `Proposals`; e2e over the relay → route → review → ledger with fakes.
- [ ] D.2 Gates: `bash gates/run.sh lint` and `bash gates/run.sh test` pass.
- [ ] D.3 Live check left to the owner: `TAB_RECAP_AGENT_TOOLS=on`, daemon restart, `tab-recap mcp install` (it exits 3 while the key is off, as `hooks` does), a new Claude Code session, the plan's live
      steps.

## E. Archive

- [ ] E.1 `openspec archive agent-recap-tools` in the same merge request as the last task; `openspec validate --specs --strict`.
