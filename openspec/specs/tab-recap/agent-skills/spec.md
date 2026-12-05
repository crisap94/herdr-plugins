# tab-recap/agent-skills Specification

## Purpose

The MCP server of tab-recap serves four Agent Skills to Claude Code through the MCP Skills extension. The skills tell the agent how to
use the notes, and the daemon keeps their text in step with the installed version.

## Requirements

### Requirement: The relay answers both handshakes

The relay SHALL answer `initialize` and `server/discover` itself, without the daemon. Both answers SHALL declare the capabilities
`tools`, `resources` and the extension `io.modelcontextprotocol/skills`. The answer of `server/discover` SHALL carry the supported
versions with `2026-07-28` first, the server info in `_meta["io.modelcontextprotocol/serverInfo"]`, `ttlMs` and `cacheScope`. The relay
SHALL accept `params._meta` on every request and SHALL ignore it.

#### Scenario: A client of the new revision connects

- **WHEN** a client sends `server/discover` with `params._meta`
- **THEN** the relay SHALL answer the versions, the capabilities and the server info, and the daemon SHALL get no request.
  Test: `test/agent/relay.test.ts`, "server/discover answers locally".

#### Scenario: A client of the new revision sends no initialize

- **WHEN** a client sends `server/discover`, then `skills/list` with id 0, `resources/list` and `tools/list`, all with `params._meta`
- **THEN** the relay SHALL answer each one, and a request with id 0 SHALL NOT be taken for a notification.
  Test: `test/agent/relay.test.ts`, "a request with id 0 is answered".

#### Scenario: A client of an earlier revision connects

- **WHEN** a client sends `initialize` with an earlier protocol version
- **THEN** the relay SHALL answer that version with the same capabilities.
  Test: `test/agent/relay.test.ts`, "initialize echoes the client protocol version".

### Requirement: The relay forwards every other method

The relay SHALL send each method that it does not answer itself to the daemon. The request has the kind `rpc`, the caller, the method
and the params. It SHALL return the result of the daemon, or the code and the message of the daemon as a JSON-RPC error. With the daemon
down, or with an answer it does not understand, it SHALL answer -32603. The kinds `list` and `call` SHALL stay in use for the tools.

#### Scenario: Skill methods are forwarded

- **WHEN** a client sends `skills/list`, `skills/get` or `resources/read`
- **THEN** the daemon SHALL get a request of the kind `rpc` with the caller of the relay and the same params.
  Test: `test/agent/relay.test.ts`, "skills/list, skills/get, resources/read and resources/list are forwarded".

#### Scenario: The daemon is down

- **WHEN** a client sends `skills/list` and no daemon runs
- **THEN** the relay SHALL answer -32603 with the text that tab-recap is not reachable.
  Test: `test/agent/relay.test.ts`, "with no daemon, an rpc request answers -32603".

#### Scenario: The tools still work

- **WHEN** a client sends `tools/list` or `tools/call`
- **THEN** the relay SHALL post the kinds `list` and `call` as before.
  Test: `test/agent/relay.test.ts`, "tools/list posts a list request", "tools/call posts the tool".

### Requirement: The daemon serves four skills

The daemon SHALL serve the skills `working-memory`, `checkpoint`, `catch-up` and `troubleshoot` at the URIs `skill://<name>/SKILL.md`.
`skills/list` SHALL return each skill with its frontmatter and one resource that has a `digest` and a `size`. `skills/get` SHALL return
one such entry. `resources/read` SHALL return the served text as `text/markdown`. An unknown URI SHALL give -32602, and an unknown method -32601.

#### Scenario: The list

- **WHEN** a followed Claude Code lane asks `skills/list`
- **THEN** the answer SHALL hold the four skills, each with a digest and a size that match the served text.
  Test: `test/agent/skills.test.ts`, "skills/list returns the four skills".

#### Scenario: One skill and its text

- **WHEN** the lane asks `skills/get` and `resources/read` for `skill://checkpoint/SKILL.md`
- **THEN** the entry and the text SHALL match, and the digest of the text SHALL equal the digest of the entry.
  Test: `test/agent/skills.test.ts`, "skills/get answers one skill".

#### Scenario: An unknown URI

- **WHEN** the lane asks for a URI that the daemon does not serve
- **THEN** the daemon SHALL answer -32602.
  Test: `test/agent/skills.test.ts`, "an unknown uri".

#### Scenario: Over the real route

- **WHEN** a relay talks to a running daemon
- **THEN** the lane SHALL get the four skills and the text of one of them.
  Test: `test/agent/agent-skills-e2e.test.ts`, "the daemon serves the four skills".

### Requirement: The skill files are valid

Each skill SHALL be a file `tab-recap/skills/<name>/SKILL.md` that starts with YAML frontmatter with `name` and `description`. The `name`
SHALL equal the folder. The description SHALL have at most 1 024 characters. Each served skill SHALL be smaller than 100 KB. The `digest`
SHALL be `sha256:` and 64 lowercase hex characters over the served bytes. The `size` SHALL be the byte length of the same bytes.

#### Scenario: Valid files

- **WHEN** the test reads the four served skills
- **THEN** each has valid frontmatter, a name equal to its folder, a size under 100 KB and no placeholder.
  Test: `test/agent/skills.test.ts`, "every skill has valid frontmatter", "the digest and the size describe the served bytes".

### Requirement: The skill text is in step with the version

The daemon SHALL fill each placeholder with the value of the installed version, so that no `{{` stays in the served text. The files SHALL
be embedded in the compiled binary and SHALL be read from the source tree in the source run.

#### Scenario: The limits of this version

- **WHEN** the limits in `AGENT_LIMITS` change
- **THEN** the served text SHALL carry the new numbers and the digest SHALL change.
  Test: `test/agent/skills.test.ts`, "the placeholders carry the limits", "a template that names a placeholder without a value fails".

#### Scenario: Every refusal text is explained

- **WHEN** a tool can return a refusal text
- **THEN** the skill `troubleshoot` SHALL quote its first words.
  Test: `test/agent/skills.test.ts`, "troubleshoot quotes the start of every refusal text".

### Requirement: Every caller gets the skills while the tools are on

While `TAB_RECAP_AGENT_TOOLS` is on, the daemon SHALL serve the skills to every caller, with no caller resolution. The text is general
how-to and holds no data of a session. Every result SHALL have `cacheScope: "public"` and `ttlMs` 300 000. `resources/list` SHALL answer
a complete list of the skill files and SHALL never be an error. With no skill catalog, the daemon SHALL answer an empty complete list.
Claude Code reads `skills/list` once at connect time, before herdr follows the new lane.

#### Scenario: A caller that is no lane

- **WHEN** a caller with no pane and no session, or with an unknown conversation, asks `skills/list`, `skills/get`, `resources/read` and `resources/list`
- **THEN** the daemon SHALL answer the four skills, the text and the four resources.
  Test: `test/agent/skills.test.ts`, "an unresolved caller (no lane, no pane, no session) still gets the four skills".

#### Scenario: A lane that is not followed yet

- **WHEN** a relay asks `skills/list` for a pane and a session that no lane holds
- **THEN** the daemon SHALL answer the four skills.
  Test: `test/agent/agent-skills-e2e.test.ts`, "the daemon serves the four skills".

#### Scenario: The tools are off

- **WHEN** the daemon has no skill catalog
- **THEN** `skills/list` and `resources/list` SHALL answer an empty complete list, not an error.
  Test: `test/agent/skills.test.ts`, "with the agent tools off the daemon has no skill catalog".

### Requirement: The tool schemas have no identity field

No tool schema SHALL have a field that names the session, the pane, the tab, the task or the caller.

#### Scenario: No identity field

- **WHEN** the tools are listed
- **THEN** no schema SHALL have an identity field.
  Test: `test/agent/skills.test.ts`, "the tool schemas still carry no identity field".

### Requirement: The daemon refreshes the relay file at start

With `TAB_RECAP_AGENT_TOOLS` on, the daemon SHALL render the relay at start and, when `<state>/agent-mcp.mjs` exists with other bytes,
SHALL write the new bytes atomically at mode 0600. It SHALL leave a current file untouched, SHALL create no file that does not exist, and
SHALL write nothing with the key off. A failure to write SHALL be logged and SHALL not stop the daemon.

#### Scenario: A stale relay

- **WHEN** the daemon starts and the relay file has old bytes
- **THEN** the file SHALL hold the current relay at mode 0600.
  Test: `test/agent/agent-skills-e2e.test.ts`, "at start the daemon rewrites a stale relay file".

#### Scenario: A current or absent relay

- **WHEN** the daemon starts and the file is current, or does not exist
- **THEN** the file SHALL not change and no file SHALL appear . Test: the same test.

#### Scenario: The tools are off

- **WHEN** the daemon starts with the key off
- **THEN** the relay file SHALL keep its bytes.
  Test: `test/agent/agent-skills-e2e.test.ts`, "with the agent tools off".

### Requirement: The skill text matches what the plugin writes and runs

The skill `working-memory` SHALL show the shape of every change line that the prompt feed writes. This includes each verdict with
`to close` and `to add`, the closed line with its text, and the `new` and `updated` lines of every kind of note. The skill
`troubleshoot` SHALL give commands that an agent can run as written. It SHALL tell that a relay from before an upgrade needs a restart
of Claude Code.

#### Scenario: Every change line is shown

- **WHEN** the feed renders each kind of verdict for a close and an add, a closed fact, and new and updated facts
- **THEN** `working-memory` SHALL show the shape of each line.
  Test: `tab-recap/test/agent/skills.test.ts`, "working-memory shows the shape of every change line the prompt feed writes".
