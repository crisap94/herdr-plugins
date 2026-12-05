# Proposal: Claude Code gets four tab-recap skills from the MCP server

## Why

The agent tools tell Claude Code what the tools do. They do not tell it when to read the notes, how to write a good proposal or what
to do after a rejection. The user also has no short command to bring the notes up to date before a /clear. The MCP Skills extension
lets a server serve Agent Skills to Claude Code. The server already exists: the relay `agent-mcp.mjs` and the route `/agent/mcp`.
A skill comes from the daemon, so its text always matches the installed version.

## What changes

- The relay answers `server/discover` itself, next to `initialize`. Both name the capabilities `tools`, `resources` and the extension
  `io.modelcontextprotocol/skills`.
- The relay forwards every method it does not answer itself, as one new request kind `rpc` with the method and the params. A future
  method needs no change in the relay.
- The daemon serves four skills: `working-memory`, `checkpoint`, `catch-up` and `troubleshoot`. It answers `skills/list`,
  `skills/get`, `resources/read`, `resources/list` and `resources/templates/list`.
- The skill files live in `tab-recap/skills/<name>/SKILL.md` and are embedded in the build. The daemon fills the placeholders with the
  limits and the setting names of the installed version before it serves them. The digest covers the served bytes.
- While the agent tools are on, every caller gets the skills, also a caller that no lane holds yet. Claude Code reads `skills/list`
  once at connect time, before herdr follows the new lane.
- At start, when the agent tools are on and `agent-mcp.mjs` exists, the daemon renders the relay again and writes it when it differs.
  After an upgrade nobody needs to run `tab-recap mcp install` again.

## Out of scope

- Other harnesses than Claude Code. Codex has no relay.
- Skills with more than one file, and `resources/directory/read`.
- Paging of the skill list: there are four skills.
- A change of the five tools, of their schemas or of the review of proposals.
- A new setting. The skills follow `TAB_RECAP_AGENT_TOOLS`.

## Changelog label

`changelog::added`.
