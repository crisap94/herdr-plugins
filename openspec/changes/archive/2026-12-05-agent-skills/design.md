# Design: Claude Code gets four tab-recap skills from the MCP server

## Context

| Fact | Where |
| --- | --- |
| The relay answers `initialize`, `ping` and notifications. It forwards `tools/list` and `tools/call` | `src/adapters/agent/relay-script.ts` |
| The daemon finds the caller from the pane and the session the relay sends | `src/adapters/agent/callers.ts` |
| Claude Code 2.1.331 and newer reads skills from an MCP server. Public beta. Not in `claude -p`. 100 skills for each server, 100 KB for each text file, 400 KB for each skill | Claude Code docs, "Use skills from MCP servers" |
| The Skills extension targets protocol revision 2026-07-28. A server declares `resources` and `extensions` in `server/discover` | MCP Skills extension, `specification/beta/skills.mdx` |
| Claude Code asks a stdio server whether it supports the newer revision, and connects older servers on the earlier handshake | Claude Code docs, "MCP client runtimes" |

## Decisions

### D1. The relay answers both handshakes

`initialize` stays, for older clients and for the tool flow of today. `server/discover` is new. Both return the same capabilities.
`server/discover` is answered in the relay and not in the daemon. It holds static facts: versions, capabilities, name. The answer must
work when the daemon is down, or Claude Code would take the server for an old one. A request of the new revision carries `params._meta`.
The relay accepts it and ignores it, except that it marks the results of `tools/list` and `tools/call` with `resultType: "complete"`.

### D2. The relay forwards every other method

A method that the relay does not know goes to the daemon as `{kind: 'rpc', caller, method, params}`. The daemon answers
`{kind: 'rpc', ok, result}` or `{kind: 'rpc', ok: false, code, message}`. The relay turns it into a JSON-RPC result or error. The
daemon answers `-32601` for a method it does not know. The kinds `list` and `call` stay, so a relay of an earlier version still works
with a daemon of this version. With the daemon down, a forwarded method answers `-32603` with the text "not reachable".

### D3. The daemon refreshes the relay file at start

A skill needs a relay that forwards `rpc`. A relay file of an earlier version does not. At start, when `TAB_RECAP_AGENT_TOOLS` is
`on` and `<state>/agent-mcp.mjs` exists, the daemon renders the relay and writes it atomically at mode 0600 when the bytes differ.
When the file does not exist, the user never ran `mcp install`, and the daemon writes nothing. When it is current, the daemon does not
touch it. A failure to write is logged and does not stop the daemon. A Claude Code session that runs now keeps its old relay until it
restarts.

### D4. The skill text is a file, with placeholders

`tab-recap/skills/<name>/SKILL.md` is plain Markdown that a person can read and lint. The adapter `src/adapters/agent/skills.ts`
imports each file with `import ... with { type: 'text' }`. Bun embeds such a file in the compiled binary and reads it from the source
tree in the source run. No new package is needed. `bin/inputs.ts` adds the folder `skills` to the fingerprint, so a changed skill
builds the binary again. A placeholder `{{name}}` is filled from `AGENT_LIMITS` and `AGENT_SETTING_KEYS`. A placeholder without a value
stops the daemon at the first build of the catalog, and a test keeps the files and the values together. The digest is
`sha256` over the served UTF-8 bytes. A new version with other limits changes the digest, and Claude Code asks again for approval.

### D5. Who sees the skills

Every caller, while the agent tools are on. The first design used the caller resolution of the tools. A live run then showed that
Claude Code reads `skills/list` once at connect time, before herdr follows the new lane. A refused caller then never got the skills.
The skill text is general how-to and holds no data of a session, so there is nothing to protect. Every result has
`cacheScope: "public"` and a `ttlMs` of 300 000. An unknown uri answers `-32602`.

### D6. Four skills

`working-memory` holds the rules and the model invokes it. `checkpoint` and `catch-up` are for the user to type. `troubleshoot` maps
each refusal text to a fix. A test checks that every refusal text of the source appears in `troubleshoot`.

## Risks

- **Beta feature.** The feature, its limits and its approval flow can change. The relay needs no change for most of it (D2).
- **Protocol revision.** The answer of `server/discover` and the marks on results follow the revision 2026-07-28 and a reading of its
  extension. Claude Code 2.1.337 could not be traced in this change. The relay answers both handshakes, so a wrong guess about the
  new one leaves the old flow working.
- **A skill list read too early.** A new session is not followed before its first turn. The first `skills/list` can be empty. The short
  `ttlMs` of an empty list limits the harm. A restart of Claude Code after the first prompt always shows the skills.
- **A running relay is old.** The refresh of D3 acts on the next Claude Code session.

## Why no built-in fits

- `node:crypto` makes the digest. The relay itself is plain JavaScript with the built-ins of Bun only.
- The frontmatter is two lines, `name` and `description`. A line match reads it. A YAML parser would be a new package, and a test
  checks the frontmatter with `Bun.YAML`.
