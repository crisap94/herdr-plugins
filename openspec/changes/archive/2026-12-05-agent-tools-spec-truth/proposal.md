# Proposal: the agent-tools spec says what the code does

## Why

The spec of the agent tools has two faults.

- It says the daemon finds the caller by pane. Since MR !623 the daemon finds the lane from the Claude Code session id. The pane id is a fallback.
- It lacks requirements that the code and the tests already hold. These are the relay, the install command, the limits, the verdict wait, the review-off refusal and the default setting.

A reader of the spec cannot learn how the tools behave. A test can change a rule that no requirement names.

## What changes

- MODIFIED: two requirements, "A call speaks for the caller's own session only" and "The agent proposes, it never writes".
- ADDED: the lane is found by the session id.
- ADDED: the pane id decides only when no session id is sent.
- ADDED: the tools are off by default.
- ADDED: the relay and the commands `tab-recap mcp install` and `uninstall`.
- ADDED: the limits, the verdict wait with the pending rows, and the review-off refusal.
- Each scenario names the test that holds it.
- One new test, `tab-recap/test/agent/review-restart.test.ts`, holds the rule that the daemon drops pending rows at start.

No behaviour changes.

## Out of scope

- A change to the code of the tools, the relay or the review.
- The change feed and the eval: they have their own specs.

## Changelog label

`changelog::internal`.
