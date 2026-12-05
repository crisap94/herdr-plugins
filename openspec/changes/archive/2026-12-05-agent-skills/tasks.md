# Tasks: Claude Code gets four tab-recap skills from the MCP server

Paths are under `tab-recap/`. No test starts a real `claude` process or registers an MCP server. The relay is imported as a module with
fake streams.

## 0. Change

- [x] 0.1 This change (proposal, design, tasks, `specs/tab-recap/agent-skills/spec.md`).

## A. The relay and the wire

- [x] A.1 `src/wire/agent/contract.ts`: request kind `rpc`, `AgentRpcReply`, `AGENT_SKILLS`, `AGENT_SETTING_KEYS`;
      `src/recap/application/agent-request.ts` decodes `rpc`.
- [x] A.2 `src/adapters/agent/relay-script.ts`: `server/discover`, the capabilities, generic forwarding, `_meta` marks.
- [x] A.3 Verify: `test/agent/relay.test.ts`.
- [x] A.4 The gates pass (`bash gates/run.sh lint`; the tests of the group).

## B. The skills

- [x] B.1 `skills/<name>/SKILL.md` for the four skills, in Simplified Technical English (Strict), checked with `ste-lint`.
- [x] B.2 `src/ports/agent-skills.ts`, `src/adapters/agent/skills.ts` (embedded text, placeholders, digest),
      `src/recap/application/agent-skill-rpc.ts`, the branch for `rpc` in `src/recap/application/agent-tools.ts`,
      `src/adapters/agent/wiring.ts`, `bin/inputs.ts` (the folder `skills` in the fingerprint), `types/bun.d.ts`.
- [x] B.3 Verify: `test/agent/skills.test.ts`; the compiled binary builds with the embedded skills (`bun bin/build.ts`).
- [x] B.4 The gates pass.

## C. The relay refresh

- [x] C.1 `refreshRelay` in `src/adapters/agent/install.ts`, called by `src/daemon/slots/hooks.ts` when the tools are on.
- [x] C.2 Verify: `test/agent/agent-skills-e2e.test.ts` (served skills over the real route; stale, current, absent and off).
- [x] C.3 The gates pass.

## D. Docs

- [x] D.1 `README.md`, `GUIDE.md`, `docs/REFERENCE.md` and `llms.txt` (a "Skills" part; the relay refresh; no advice to run
      `mcp install` again after an upgrade). `tab-recap/CONTEXT.md` gets the new nouns first.
- [x] D.2 The gates pass, with `test/docs-names.test.ts`.

## E. Archive

- [x] E.1 `openspec validate agent-skills --strict`, then `openspec archive agent-skills` in this merge request.
