## ADDED Requirements

### Requirement: The skill text matches what the plugin writes and runs

The skill `working-memory` SHALL show the shape of every change line that the prompt feed writes. This includes each verdict with
`to close` and `to add`, the closed line with its text, and the `new` and `updated` lines of every kind of note. The skill
`troubleshoot` SHALL give commands that an agent can run as written. It SHALL tell that a relay from before an upgrade needs a restart
of Claude Code.

#### Scenario: Every change line is shown

- **WHEN** the feed renders each kind of verdict for a close and an add, a closed fact, and new and updated facts
- **THEN** `working-memory` SHALL show the shape of each line.
  Test: `tab-recap/test/agent/skills.test.ts`, "working-memory shows the shape of every change line the prompt feed writes".
