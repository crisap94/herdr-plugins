# Design: the lane's agent reads its session's ledger and proposes changes to it

## Context

| Fact | Where |
| --- | --- |
| The hook socket is owner-only (0600 in a 0700 folder), loopback admission, 1 MiB body; a local route is put before the library handler | `src/adapters/hooks/endpoint.ts` (`routeHookRequests`, `/pre-compact/claude`) |
| The board is keyed by pane; a lane carries the session herdr reports | `src/recap/domain/board.ts`, `lane.ts`, `fold.ts` `onSession` |
| A session's scope and key come from `ScopeBook.targetOf(view, lane)`; scope-lane rows remember which sessions a pane held | `src/engine/scope-book.ts`, `src/adapters/db/session-scopes.ts` |
| A fact is closed outside a run by `AnsweredByHand` through `Stories.keep` (the tab's latest run is the run of record), then `republish(tab)` | `src/recap/application/need-answer.ts`, `src/adapters/desktop/engine.ts` |
| The ledger's gates | `packages/session-ledger/src/recap/domain/gates/ledger-gates.ts` |
| An MCP child of Claude Code inherits `HERDR_PANE_ID` and gets `CLAUDE_CODE_SESSION_ID` of its own session (observed, not documented); `/clear` keeps the same MCP process and its old session id; the tool timeout defaults to about 28 h | probes of 2026-12-04 |
| tab-recap adds no runtime package | `openspec/config.yaml` |

## Decisions

### D1. Identity comes from the relay's environment, checked against herdr's board

The relay sends `{harness, pane, session}` from `HERDR_PANE_ID` and `CLAUDE_CODE_SESSION_ID`; the model controls only tool
arguments. `AgentCallers.resolve`: no pane → `no-pane`; no lane of that harness on the pane → `not-a-lane`; the lane's scope
target (`targetOf`). With a session id, it must be the lane's current session, or the session the pane held immediately before
the current one when the board has not reported it again since the current session first appeared (scope-lane `last_seen`
against the current row's `first_seen`: it was superseded, as after `/clear`). Any other id is `session-mismatch` (a nested
Claude started inside the pane, or a session two steps back). Without one, the caller is resolved with
`sessionChecked: false`: reads are allowed, proposals are refused `no-session`.

### D2. One route, one contract

`src/wire/agent/contract.ts` holds the request and response (`list` → tool definitions; `call` → `{text, isError}`), the tool
names, the env names and the limits. The daemon owns the tool definitions, so a new tool needs no relay change.

### D3. The relay is rendered, version-independent plain JavaScript

`tab-recap mcp install` writes `agent-mcp.mjs` into the state folder (as `hooks install` writes the curl shim) and registers
it with `claude mcp add -s user tab-recap -- bun <state>/agent-mcp.mjs`; `uninstall` removes both. It speaks newline-delimited
JSON-RPC on stdio (`initialize` with the client's protocol version, `ping`, `tools/list`, `tools/call`, notifications
ignored) and Bun's `fetch` over the unix socket, with a 60 s timeout; the daemon down is a tool error text, never a hang.

### D4. Proposals, never writes

`recap_propose_close` and `recap_propose_add` create a proposal row and queue a **proposal review**; the plugin applies an
accepted one: a close through `Stories.keep` as `AnsweredByHand` does, an add through `Ledger.apply` on the tab's latest run,
both after the ledger's gates, then `republish`. A gate's refusal is a `rejected` verdict with the gate's reason; the gates run on the facts read again after the verdict, and the
ledger write and the decision are one transaction. One review at a time per scope, at most 5 pending per session, at most 20
reviews per session in any rolling hour (`too-many-reviews`), at most 3 rounds per chain: a reply's round is one more than the
highest round of its chain (`reply_to` parents followed to the root). Never the goal; a decision needs a why.

### D5. The review is a GPT job like the curator

Input XML `proposal_review_input` v1 (`schema/proposal-review-input.dtd`, serializer `xml.ts`): the task's open and recently
closed facts with short ids, the proposal and its earlier rounds, the last turns (12 000 characters, the compaction
input's reader) of the conversation the proposal came from (its stored session); when that transcript cannot be read the input
carries `unreachable="yes"` and no turns. The closed facts shown are those closed within `CLOSED_SHOWN_MS`, in one helper that
the agent tools and the review share. Answer JSON `{verdict, reason}` (reason ≤ 24 words), checked like the other jobs' answers, one retry. Harness
through the harness port; `TAB_RECAP_REVIEW_BY/_MODEL/_EFFORT` default to the curator's settings (plugin jobs stay on GPT).

### D6. The tool waits, then answers pending

`submit` waits up to `AGENT_LIMITS.verdictWaitMs` (45 s) for the verdict; past it the answer is `pending #p…` and the verdict is
listed by `recap_proposals` (and by change 3's feed).

### D7. Short ids

A fact's short id is `#` and the shortest prefix of a hash of its id that no other fact of the caller shares, at least 6 hex
digits (`src/recap/domain/short-ids.ts`, the one helper). A prefix that two facts share names none of them, and a short id that
is not the caller's answers exactly as an unknown one. A proposal's short id has the same form with `#p` in front. The restore
render gets an ids option; the handoff's bytes do not change.

## Risks

- `CLAUDE_CODE_SESSION_ID` in an MCP child is not documented; if it disappears, callers resolve with `sessionChecked: false` and
  can read but not propose until another check exists.
- The review can be wrong both ways; change 4 measures it on a labelled corpus before `TAB_RECAP_AGENT_TOOLS` defaults on.
- The agent's own Bash can still read the store; the README documents Claude Code deny rules for the state folder.

## Hand-written pieces kept

The relay's JSON-RPC: no built-in speaks MCP, and the MCP SDK would be a runtime package the repository does not add.
