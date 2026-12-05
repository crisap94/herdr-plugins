# Proposal: a resumed Claude Code session keeps true notes

## Why

A QA run of the agent skills on tab-recap 3.19.0 found three faults after a restart of Claude Code.

1. The writer replayed old turns. The session started in the repository root at 03:11Z. At 03:57Z it moved into a git worktree.
   tab-recap then kept a cursor for each transcript path. On the resume, Claude Code moved the whole transcript back to the first path.
   tab-recap read it from the cursor of that path, 15.7 MB, from the morning. The cursor of the newer path was 25.0 MB. The writer
   replayed 10 MB of old turns. It added old facts again with new times. It wrote old states into Goal and Now and closed current notes.
2. The restore on the first prompt after a resume had no short ids and no line that names the tools. The agent could not propose a
   change from it. The restore at a compaction has both.
3. The skill `working-memory` showed the change lines in a shape that the feed does not write. The skill `troubleshoot` gave a command
   that an agent cannot run. It did not tell that a restart of Claude Code is necessary after an upgrade.

## What changes

- A moved transcript keeps the furthest cursor of the session. The lane can hold a cursor for another path of the same agent that is
  further. Then the reader carries it when the two files have the same start.
- When the old file is gone, the reader carries a Claude transcript if three things are true. The base names are the same. The new file
  is long enough. A line ends at the cursor. A daemon restart does not stop the carry.
- With `TAB_RECAP_AGENT_TOOLS` on, the restore on the first prompt after a clear or a resume starts each fact with its short id. It ends
  with the line that names the tools, as the compaction restore does.
- `working-memory` shows each change line as the feed writes it and the kinds of note. It tells what to do when a note does not agree
  with the work. A test renders every kind of line and checks the skill.
- `troubleshoot` gives `herdr plugin action invoke tab-recap.status`. It tells that `/reload-plugins` and `/reload-skills` do not start
  the relay again.
- The new file `tab-recap/docs/claude-md-section.md` holds a section for the `CLAUDE.md` of the user. It tells each agent to load
  `working-memory` and to read the notes at the start. It tells the agent to propose while the evidence is recent. A subagent does not
  propose.
- `llms.txt` has a new step 9c that appends the section once, after the agent asks the user. The README and the guide name it as
  optional. The install steps no longer tell the user that `/reload-plugins` loads the tools.

## Out of scope

- Repair of facts that a replay already wrote. The agent proposes closes for them.
- A transcript that moves to a file with other bytes before the cursor. tab-recap reads it as a new transcript, as before.

## Changelog label

`changelog::fixed`, with `changelog::session-ledger::fixed` for the package.
