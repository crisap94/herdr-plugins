# Tasks: the agent is told what changed in its session's ledger, at its next prompt

Paths are under `tab-recap/`. Built against the contracts of `agent-recap-tools` (`src/wire/agent/contract.ts`,
`src/ports/agent-tools.ts`); `Proposals.decidedSince` is a port here, faked in tests. No test makes a model call or runs a real
`claude`, `codex` or `opencode` process.

## 0. Change

- [x] 0.1 This change (proposal, design, tasks, `specs/tab-recap/change-feed/spec.md`).

## A. The hook

- [x] A.1 `UserPromptSubmit` in `HOOK_EVENTS.claude` (`src/wire/hooks/contract.ts`), `prompt-submit` in `HookKind` and `KINDS`
      (`src/adapters/hooks/layer.ts`), a branch in `src/adapters/hooks/receiver.ts`. Verify: `test/hooks/install.test.ts` — install writes
      the entry once, a second install changes nothing, uninstall restores the file.

## B. The feed

- [x] B.1 `src/recap/domain/feed.ts` (pure; short ids come from `src/recap/domain/short-ids.ts`), `src/ports/change-feed.ts`,
      `src/recap/application/change-feed.ts` (design D1–D5).
- [x] B.2 `src/adapters/hooks/feed-facts.ts` (the session's facts and the restore, over the store), `src/adapters/hooks/prompt-feed.ts`
      (wiring and the setting's default), `HOOK_LIMITS.feedBytes`.
- [x] B.3 Verify e2e in process on a real store and the real hook endpoint (`test/hooks/change-feed.test.ts`): nothing when unchanged;
      writer closes and additions told once with short ids; an operator's answer; a verdict once and its applied fact not repeated; the
      1 500-byte cap; the setting; an unfollowed lane. And on the daemon (`test/e2e/recap/e2e-140-…`): a resume's first prompt restores,
      a later writer run is fed.

## C. State and settings

- [x] C.1 Migration `024-feed-cursor.ts` (renumbered 25 at the join) and `FeedCursorRepository` (Drizzle builders,
      `writeTransaction`), `PaneScopesRepository`; `Store.feedCursors` and `Store.paneScopes`.
- [x] C.2 Restore after a clear: `test/hooks/change-feed.test.ts` — the previous session's facts once within 9 000 bytes, after a resume,
      none for a pane without facts, none for a session whose start was not seen, none after `compact`.
- [x] C.3 `TAB_RECAP_HOOKS_FEED` (and `TAB_RECAP_AGENT_TOOLS` where change 2 has not yet added it) in `src/daemon/slots.ts`,
      `src/daemon/settings.ts`, `config.example.env`; README and `docs/REFERENCE.md`.
- [x] C.4 Gates: `bash gates/run.sh lint` and `bash gates/run.sh test` pass.

## D. Join

- [x] D.1 Renumber the migration to follow `024-proposals`; set `SlotContext.proposals` to change 2's `Proposals`; join
      `HOOK_EVENTS`, the slot keys and the docs with change 2's edits.
- [ ] D.2 Live check left to the owner: `tab-recap hooks install`, `TAB_RECAP_HOOKS_FEED=on`, daemon restart, a prompt after a writer run.

## E. Archive

- [x] E.1 `openspec archive change-feed` in the same merge request as the last task; `openspec validate --specs --strict`.
