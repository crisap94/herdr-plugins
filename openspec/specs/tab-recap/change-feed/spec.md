# tab-recap/change-feed Specification

## Purpose

The agent of a followed Claude lane is told, at its next prompt, what changed in its session's ledger since its last prompt, and gets its
facts back at the first prompt after `/clear` or a resume.

## Requirements

### Requirement: The hook for a prompt submit is installed with the others

`tab-recap hooks install` SHALL write one `UserPromptSubmit` entry into Claude's settings next to `Stop`, `SessionStart` and
`PreCompact`, SHALL write nothing when it is already there, and `uninstall` SHALL remove it.

#### Scenario: Installing twice

- **WHEN** `hooks install` runs twice
- **THEN** Claude's settings SHALL hold one `UserPromptSubmit` group for the shim and the second run SHALL change nothing

### Requirement: A prompt submit answers what changed, or nothing

On a prompt submit of a followed Claude lane with `TAB_RECAP_HOOKS_FEED` on, the answer SHALL hold two things.
The first is the verdicts of the session's proposals decided since its cursor. The second is the facts of its tasks closed, added or
updated since then, each with its short id. The answer SHALL be empty when there is nothing. The cursor SHALL move to the time of the answer. A session no lane follows SHALL get nothing.

#### Scenario: Nothing changed

- **WHEN** a session's prompt is submitted twice with no change to its facts between them
- **THEN** both answers SHALL be empty

#### Scenario: The writer closed and added

- **WHEN** a writer run closes a need and adds another between two prompts
- **THEN** the second prompt's answer SHALL name both with short ids and the third prompt's answer SHALL be empty

#### Scenario: The operator answered a need

- **WHEN** the operator answers a need from the column between two prompts
- **THEN** the second prompt's answer SHALL name the need as closed (answered)

#### Scenario: A verdict

- **WHEN** the review decides a proposal of the session between two prompts
- **THEN** the second prompt's answer SHALL give its verdict and reason once, and SHALL NOT list again the fact the proposal applied

#### Scenario: A lane that is not followed

- **WHEN** a prompt arrives for a session no lane follows
- **THEN** the answer SHALL be empty

### Requirement: The feed is short

The answer SHALL be at most 1 500 bytes; items that do not fit SHALL be replaced by a last line counting them.

#### Scenario: Forty new needs

- **WHEN** forty needs were added since the last prompt
- **THEN** the answer SHALL be at most 1 500 bytes and end with the number of items left out

### Requirement: The first prompt after a clear or a resume restores the facts, once

`SessionStart` with source `startup`, `clear` or `resume` SHALL answer nothing and mark the session. The first prompt of a marked
session SHALL answer the restore text, fitted to the compaction restore's budget, of the session's own facts or else of the facts of the
session the pane held before, and SHALL answer nothing when there are none; the following prompts SHALL get the feed. A `SessionStart`
with source `compact` SHALL NOT mark the session. `TAB_RECAP_HOOKS_RESTORE=off` SHALL turn the restore off.

#### Scenario: After a clear

- **WHEN** the pane's previous session had facts, the agent runs `/clear`, and its first prompt is submitted
- **THEN** the answer SHALL hold the previous session's facts within 9 000 bytes, and the next prompt's answer SHALL NOT repeat them

#### Scenario: A pane without facts

- **WHEN** a session starts in a pane whose earlier sessions had no facts
- **THEN** its first prompt's answer SHALL be empty

### Requirement: The feed's setting follows the agent tools

`TAB_RECAP_HOOKS_FEED` SHALL be `on` or `off`; when it is unset it SHALL be `on` exactly when `TAB_RECAP_AGENT_TOOLS` is `on`.

#### Scenario: Unset with the tools off

- **WHEN** neither key is set
- **THEN** a prompt submit SHALL answer nothing and SHALL write no cursor

### Requirement: An old fact the writer changed is told as updated, not as new

A fact whose first time is after the cursor SHALL be told as new. An open fact whose first time is at or before the cursor, and whose
last change is after it, SHALL be told as updated. The feed SHALL NOT tell an updated fact as new.

#### Scenario: The writer reworded an old fact

- **WHEN** a writer run changes the text of a need that existed at the last prompt
- **THEN** the next prompt's answer SHALL name the need as updated and SHALL NOT name it as new
- **AND** the prompt after it SHALL get an empty answer
- **AND** the test `says an old fact the writer reworded after the last prompt is updated, not new` holds it

### Requirement: The restore after a clear or a resume carries the short ids while the tools are on

With `TAB_RECAP_AGENT_TOOLS` on, each fact of the restore on the first prompt SHALL start with its short id. The text SHALL end with the
line that names the tools. The compaction restore does the same. With the tools off, the restore SHALL have no short id and no tools line.

#### Scenario: After a resume with the agent tools on

- **WHEN** the agent tools are on, a session resumes, and its first prompt is submitted
- **THEN** each fact of the answer SHALL start with its short id, and the answer SHALL end with the line that names the tools.
  Test: `tab-recap/test/hooks/change-feed.test.ts`, "with the agent tools on, the restore after a resume starts each note with its short id and ends with the tools line".

#### Scenario: After a resume with the agent tools off

- **WHEN** the agent tools are off, a session resumes, and its first prompt is submitted
- **THEN** the answer SHALL hold the facts with no short id and no line that names the tools.
  Test: `tab-recap/test/hooks/change-feed.test.ts`, "with the agent tools off, the restore after a resume has no short ids and no tools line".
