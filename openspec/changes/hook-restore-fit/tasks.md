# Tasks: the hook's restore fits what the agent shows whole, and the store is the owner's alone

Paths are under `tab-recap/` unless they start with `packages/`. No test makes a model call or runs a real `claude`, `codex` or
`opencode` process.

## 1. The restore's budget and fitting

- [x] 1.1 This change (proposal, design, tasks, `specs/tab-recap/agent-compaction/spec.md`, `specs/tab-recap/state-store/spec.md`).
- [x] 1.2 `HOOK_LIMITS.contextBytes = 9000` in `src/wire/hooks/contract.ts`; the restore plug in `src/daemon/engine-wire.ts` renders
      and cuts at it (design D1). Verify: `test/daemon/engine-wire-restore.test.ts` — a ledger larger than the budget gives a
      restore of at most 9 000 bytes that uses the budget and says what it left out.
- [x] 1.3 `fitGroups` takes `lastToGo` and reports `trimmed`; `fitRestore` passes every group but the goal (design D2). Verify:
      `packages/session-ledger/test/e2e/restore-text.test.ts` — the restore of a goal and sixty needs keeps the goal and the newest
      need; a handoff of sixty needs is still too large; the package's other tests pass unchanged.
- [x] 1.4 Gates: `bash gates/run.sh lint` and `bash gates/run.sh test` pass; `bun test` in `packages/session-ledger` passes.

## 2. Owner-only store

- [x] 2.1 `packages/session-ledger-sqlite`: `openDatabase` creates the folder at 0700 and keeps the file, `-wal` and `-shm` at 0600;
      `backUp` writes its copy at 0600 (design D3). Verify: `test/e2e/backup.test.ts` — a backup is 0600.
- [x] 2.2 `src/daemon/state.ts` `openStateAt` sets the state folder to 0700. Verify: `test/db/daemon-state.test.ts` — a 0755 folder
      becomes 0700 and the store and its write-ahead files are 0600.
- [x] 2.3 `README.md` and `docs/REFERENCE.md`: the restore's 9 000-byte fit and what it drops last; the store's modes.
- [ ] 2.4 Gates: `bash gates/run.sh lint` and `bash gates/run.sh test` pass; `bun test` in `packages/session-ledger-sqlite` and the
      `claude-code/` checks pass.

## 3. Archive

- [ ] 3.1 Once every other task is checked, run `openspec archive hook-restore-fit` in the same merge request as the last task, and
      `openspec validate --specs --strict`.
