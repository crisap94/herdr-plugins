# tab-recap/agent-tools Specification

## Purpose

The coding agent of a lane reads the ledger of its own session on demand and proposes closing or adding facts; tab-recap's own
review job judges each proposal and applies only what it accepts.

## Requirements

### Requirement: A call speaks for the caller's own session only

The daemon SHALL resolve a call to one followed Claude lane from the session id that the relay sends. The call SHALL NOT carry a
session, tab, scope or task from the model. A fact of another session SHALL get the same answer as an unknown fact.

#### Scenario: Two sessions in two panes

- **WHEN** the agent in pane A asks for a fact id that belongs to the session in pane B
- **THEN** the answer SHALL be the same as for an id that does not exist
- **AND** the test `an unknown short id and the short id of another agent's note get the same answer` in `tab-recap/test/agent/agent-route.test.ts` holds it

#### Scenario: A nested agent in the same pane

- **WHEN** a call carries pane A and a session id that no lane holds
- **THEN** the daemon SHALL refuse it `session-mismatch`
- **AND** the test `an unknown session is a mismatch when the pane is a Claude Code lane and not a lane when it is not` in `tab-recap/test/agent/callers.test.ts` holds it

### Requirement: The agent proposes, it never writes

A close or an add from the agent SHALL become a proposal. The proposal SHALL change no fact until the review accepts it. An accepted
proposal SHALL pass the ledger's gates before the daemon applies it. A refusal by a gate SHALL be a rejected verdict with the reason
of the gate.

#### Scenario: A rejected close

- **WHEN** the review rejects a proposal to close a need
- **THEN** the need SHALL stay open and the agent SHALL get the reason
- **AND** the test `a rejected close answers why and the fact stays open` in `tab-recap/test/e2e/recap/e2e-130-the-agent-proposes-and-the-review-judges.test.ts` holds it

#### Scenario: Convincing in a second round

- **WHEN** the review asks for evidence, the agent replies to that proposal with it, and the review accepts
- **THEN** the fact SHALL be closed with the proposed reason
- **AND** the test `asked, then a reply round with the evidence is accepted; the review sees the earlier round` in the same file holds it

#### Scenario: A gate refuses what the review accepted

- **WHEN** the review accepts a proposal that the ledger's gates refuse
- **THEN** the verdict SHALL be rejected and its reason SHALL be the reason of the gate
- **AND** the test `a model that accepts what the ledger gates refuse gets a rejected verdict with the gate's reason` in the same file holds it
- **AND** the test `a fact the writer adds while the review runs refuses the same accepted add through the gates and leaves one copy` in `tab-recap/test/agent/review-fresh-facts.test.ts` holds the late case

### Requirement: The lane is found from the session id

The daemon SHALL find the lane of a call from the session id that the call sends. The lane SHALL be the Claude lane whose current
session is that id. Otherwise it SHALL be the one Claude lane whose pane held that id just before its current session, as after
`/clear`. The pane id of the call SHALL NOT decide the lane when the call sends a session id.

#### Scenario: The session id wins over the pane

- **WHEN** a call carries pane A and the session id of the lane in pane B
- **THEN** the caller SHALL be the lane in pane B
- **AND** the test `the session id wins over the pane: the session of another lane resolves to that lane, a session no lane holds is a mismatch` in `tab-recap/test/agent/callers.test.ts` holds it

#### Scenario: After a clear

- **WHEN** a call carries the session id that the pane held before its current session
- **THEN** the caller SHALL be the lane of that pane, with its current session
- **AND** a call with the session id from two sessions back SHALL be refused `session-mismatch`
- **AND** the tests `after a /clear the session before the current one still resolves, to the pane's current session`, `a session two sessions back is refused, the one before the current one is not` and `after a /clear the previous session resolves to the pane's current session with no pane sent` hold it

#### Scenario: Two lanes could own the previous session

- **WHEN** a call carries a previous session id that two lanes could claim
- **THEN** the caller SHALL be neither lane
- **AND** the test `a previous session that two lanes could claim resolves to neither` holds it

#### Scenario: A board that names the pane by another id

- **WHEN** the board knows the pane by its herdr-core terminal id, and a call carries the app pane id or none
- **THEN** the session id SHALL still find the lane
- **AND** the test `under herdr-app the board knows the pane by its herdr-core terminal id: the session id finds the lane, with the app pane id or with none` holds it

### Requirement: A call that matches no lane is refused with a reason

When a call sends a session id and no Claude lane matches it, the daemon SHALL refuse the call. The reason SHALL be
`session-mismatch` when the pane of the call is a Claude lane. Otherwise the reason SHALL be `not-a-lane`. A lane of another harness
SHALL never be a caller.

#### Scenario: A lane of another harness

- **WHEN** a call carries the session id that only a codex lane holds
- **THEN** the daemon SHALL refuse it `not-a-lane`
- **AND** the test `a session that only a codex lane holds is not a lane for the tools` in `tab-recap/test/agent/callers.test.ts` holds it

#### Scenario: An unknown session

- **WHEN** a call carries a session id that no lane holds
- **THEN** the daemon SHALL refuse it `session-mismatch` with a Claude pane, and `not-a-lane` with no pane or another pane
- **AND** the test `an unknown session is a mismatch when the pane is a Claude Code lane and not a lane when it is not` holds it

### Requirement: The pane id decides only when no session id is sent

When a call sends no session id, the daemon SHALL use the pane id of the call. A call with no pane id SHALL be refused `no-pane`. A
pane that is not a Claude lane SHALL be refused `not-a-lane`. A Claude lane with no session SHALL be refused `not-followed`. A
proposal with no session id SHALL be refused, and a read SHALL be answered.

#### Scenario: Refusals with no session id

- **WHEN** calls carry no session id and no pane, an unknown pane, or a Claude lane with no session
- **THEN** the refusals SHALL be `no-pane`, `not-a-lane` and `not-followed`
- **AND** the test `a claim that names no lane is refused` in `tab-recap/test/agent/callers.test.ts` holds it

#### Scenario: A read with no session id

- **WHEN** a call carries a pane and no session id
- **THEN** the daemon SHALL resolve the caller unchecked, and SHALL answer a read and refuse a proposal
- **AND** the tests `with no session id the caller is resolved unchecked` in the same file and `proposals are refused without a checked session, reads are not` in `tab-recap/test/agent/agent-route.test.ts` hold it

### Requirement: The agent tools are off by default

`TAB_RECAP_AGENT_TOOLS` SHALL be off when it is unset. With it off, the daemon SHALL start no agent slot and the hook endpoint SHALL
have no agent route.

#### Scenario: The setting is unset

- **WHEN** the daemon starts with `TAB_RECAP_AGENT_TOOLS` unset
- **THEN** it SHALL start no agent slot, and it SHALL start one when the key is `on`
- **AND** the test `the agent tools slot is off unless its key says on` in `tab-recap/test/daemon-slots.test.ts` holds it

#### Scenario: The route with the setting off

- **WHEN** the setting is off and a request reaches the agent route
- **THEN** the route SHALL NOT exist and other paths SHALL still reach the hook library
- **AND** the tests `without the setting the route does not exist, and other paths still reach the hook library` in `tab-recap/test/agent/agent-route.test.ts` and `with the setting off there is no agent slot and the hook endpoint has no agent route` in `tab-recap/test/agent/agent-tools-e2e.test.ts` hold it

### Requirement: The relay carries each call to the daemon

The relay SHALL speak MCP on standard input and output. With each list or call it SHALL send the daemon the pane id from
`HERDR_PANE_ID` and the session id from `CLAUDE_CODE_SESSION_ID`, or null for a missing variable. When the daemon fails, the relay
SHALL answer a tool error and SHALL stay alive.

#### Scenario: A list and a call

- **WHEN** the client sends `tools/list` and `tools/call`
- **THEN** the relay SHALL post each to the daemon with the caller from its environment, and SHALL map the answer to an MCP result
- **AND** the tests `tools/list posts a list request with the caller from the environment and returns the daemon tools`, `tools/call posts the tool and arguments and maps the daemon answer to an MCP result` and `without the herdr pane or session variables the claim carries nulls; arguments default to an empty object` in `tab-recap/test/agent/relay.test.ts` hold it

#### Scenario: A daemon that fails

- **WHEN** the socket is dead, the reply is not valid, or the daemon never answers
- **THEN** a `tools/call` SHALL end in a tool error text, and a `tools/list` over a dead socket SHALL end in a JSON-RPC error
- **AND** the tests `a dead socket turns tools/call into a tool error text and tools/list into a JSON-RPC error, and the relay stays alive`, `a bad reply (not JSON, a 500, an unknown kind) is a tool error text, never a crash` and `a daemon that never answers ends in a tool error when the relay timeout runs out` in the same file hold it

### Requirement: `tab-recap mcp` installs and removes the relay

`tab-recap mcp install` SHALL write the relay file with mode 600 in the state folder and SHALL register it with Claude once. A
second install SHALL change nothing. `tab-recap mcp uninstall` SHALL remove the registration and the file, and a second uninstall
SHALL change nothing. The exit code SHALL be 0 when the command ends. It SHALL be 1 when Claude does not run and 2 for a usage
error. It SHALL be 3 for an install while `TAB_RECAP_AGENT_TOOLS` is off. Uninstall SHALL work with the setting off.

#### Scenario: Install twice

- **WHEN** `install` runs twice
- **THEN** Claude SHALL hold one registration and the second run SHALL report nothing to change
- **AND** the tests `install writes the relay 0600 in the state folder, registers it once and is idempotent` and `install over a stale relay file rewrites it without registering twice` in `tab-recap/test/agent/mcp-command.test.ts` hold it

#### Scenario: Uninstall

- **WHEN** `uninstall` runs twice
- **THEN** the first run SHALL remove the registration and the relay file and the second run SHALL change nothing
- **AND** the test `uninstall removes the registration and the relay file, and a second uninstall changes nothing` in the same file holds it

#### Scenario: Claude does not run

- **WHEN** Claude is not reachable
- **THEN** `install` SHALL exit 1 and name the cause, and `uninstall` SHALL remove the relay file and exit 1
- **AND** the test `with claude not reachable install exits 1 and says why; uninstall still deletes the relay file and exits 1` in the same file holds it

#### Scenario: A usage error

- **WHEN** the action is missing or unknown, or extra words follow it
- **THEN** the command SHALL exit 2 with the usage line
- **AND** the test `a missing or unknown action, or extra words, exit 2 with the usage line` in the same file holds it

#### Scenario: The setting is off

- **WHEN** `TAB_RECAP_AGENT_TOOLS` is off
- **THEN** `install` SHALL exit 3 and touch nothing, and `uninstall` SHALL remove the registration and the file
- **AND** the tests `with TAB_RECAP_AGENT_TOOLS off the command exits 3 and touches nothing` and `uninstall works with TAB_RECAP_AGENT_TOOLS off: it removes the registration and the relay file` in the same file hold it

### Requirement: A session has limits on its proposals

One chain of proposals SHALL have at most 3 rounds. One session SHALL have at most 5 pending proposals. One session SHALL have at
most 20 reviews in a rolling hour. The daemon SHALL refuse a proposal over a limit with the reasons `rounds`, `too-many-pending` and
`too-many-reviews`.

#### Scenario: A fourth round

- **WHEN** the agent sends a fourth proposal of one chain
- **THEN** the daemon SHALL refuse it `rounds`
- **AND** the tests `a fourth round of one chain is refused rounds` in `tab-recap/test/e2e/recap/e2e-130-the-agent-proposes-and-the-review-judges.test.ts` and `a fourth proposal of one chain is refused rounds also when the agent replies to an older round` in `tab-recap/test/agent/review-limits.test.ts` hold it

#### Scenario: A sixth pending proposal

- **WHEN** a session has 5 pending proposals and sends another
- **THEN** the daemon SHALL refuse it `too-many-pending`
- **AND** the test `a sixth pending proposal of one session is refused too-many-pending` in the e2e file holds it

#### Scenario: The twenty-first review in an hour

- **WHEN** a session sends a twenty-first review in a rolling hour
- **THEN** the daemon SHALL refuse it `too-many-reviews`, and SHALL take a review again as the hour passes
- **AND** the test `the twenty-first review of one session within a rolling hour is refused too-many-reviews, and one is possible again as the hour passes` in `tab-recap/test/agent/review-limits.test.ts` holds it

### Requirement: A slow review leaves the proposal pending

The daemon SHALL wait at most 45 seconds for the verdict of a proposal. After that wait the answer SHALL be pending and the review
SHALL go on. The verdict SHALL then appear in the list of the session's proposals. At the start of the daemon, it SHALL drop every
proposal row that is still pending.

#### Scenario: Past the wait

- **WHEN** the review takes more than 45 seconds
- **THEN** the answer SHALL be pending and the later verdict SHALL be listed and told once
- **AND** the test `past the wait the answer is pending; the verdict is then listed by of and decidedSince` in `tab-recap/test/e2e/recap/e2e-130-the-agent-proposes-and-the-review-judges.test.ts` holds it

#### Scenario: A daemon start

- **WHEN** the daemon starts with a pending proposal row in the store
- **THEN** the row SHALL be gone, and with the tools off the start SHALL touch no row
- **AND** the test `a proposal still pending when the daemon stops is gone when it starts again, and the agent tools stay absent when the slot is off` in `tab-recap/test/agent/review-restart.test.ts` holds it

### Requirement: A review that is off is a final refusal

When no model is set for the proposal review, the daemon SHALL refuse a proposal `review-off`. The refusal SHALL say that the
review is off on this machine and that the answer is final. The daemon SHALL make no row and ask no model.

#### Scenario: No review model

- **WHEN** an agent sends a proposal and `TAB_RECAP_REVIEW_BY` is off
- **THEN** the answer SHALL be the final refusal `review-off`, and the store SHALL hold no proposal
- **AND** the tests `with no model set for the proposal review the agent gets a final refusal that names the review as off, and no row is made` in `tab-recap/test/agent/review-answers.test.ts` and `with TAB_RECAP_REVIEW_BY off, a proposal gets a final answer that the review is off` in `tab-recap/test/agent/agent-tools-e2e.test.ts` hold it
