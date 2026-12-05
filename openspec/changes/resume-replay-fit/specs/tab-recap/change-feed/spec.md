## ADDED Requirements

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
