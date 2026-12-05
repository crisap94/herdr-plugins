## Working memory: tab-recap

tab-recap keeps notes for each Claude Code conversation that runs in a herdr pane. The notes give the goal, what you do now, open
questions, decisions, next steps, links, rules and finished work. They survive a compaction, a `/clear` and a resume.

Use this section only when the tools `recap_open`, `recap_search`, `recap_propose_close`, `recap_propose_add` and
`recap_proposals` are in the session. If they are not, ignore it.

1. Load the skill `tab-recap:working-memory` and obey it. It gives the rules, the limits and the meaning of each answer.
2. At the start of a session, and after a compaction, a `/clear` or a resume, call `recap_open` before you choose the next step.
3. When you finish a piece of work, get an answer to an open question or make a decision, propose the change at once. The reviewer
   reads only the recent turns of the conversation, so the evidence must be in them.
4. Never write the notes yourself. Never tell the user that a note changed before tab-recap accepts the proposal.
5. Only the main conversation proposes. A subagent does not call `recap_propose_close` or `recap_propose_add`, because the reviewer
   cannot read the turns of a subagent.
6. If a note does not agree with the work that you see, do not act on the note. Propose to close it and give the evidence.
7. If a tool returns an error or a refusal, load the skill `tab-recap:troubleshoot`.
