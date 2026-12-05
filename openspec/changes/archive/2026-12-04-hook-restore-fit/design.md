# Design: the hook's restore fits what the agent shows whole, and the store is the owner's alone

## Context

| Fact | Where |
| --- | --- |
| The daemon's restore plug renders at `HANDOFF_BUDGET_BYTES` (16 384) and leaves `bytes` unset, so the facade cuts at its own 16 384 | `tab-recap/src/daemon/engine-wire.ts`, `packages/session-ledger/src/facade/compacted.ts` |
| A hook context over 10 000 characters is saved to a file and replaced by a 2 000-character preview; the `claude-code/` host fits to 9 000 for that reason | `openspec/changes/claude-code-host/design.md` (D6), `claude-code/src/settings.ts` |
| `fitGroups` drops the oldest of now and next, then of done, links and closed, and otherwise answers `too-large`; `restoreTextOf` turns `too-large` into `''` | `packages/session-ledger/src/recap/restore/handoff-budget.ts`, `restore-text.ts` |
| `connect` opens the file with the umask; `backUp` writes `VACUUM INTO` copies the same way; the state folder is created by herdr | `packages/session-ledger-sqlite/src/connection.ts`, `backup.ts`, `open.ts`; `tab-recap/src/daemon/state.ts` |

## Decisions

### D1. One context budget for both harnesses, beside the hook contract

`HOOK_LIMITS.contextBytes = 9000` in `src/wire/hooks/contract.ts`, next to the other hook limits. The restore plug renders at it and
returns it as `bytes`, so the facade's cut and the render agree. Codex has no documented limit of its own; one budget for every hook
answer keeps the two the same, and 9 000 bytes of facts is larger than what a compaction brief keeps (3 000 characters).

### D2. The restore drops protected notes last; the handoff never does

`fitGroups` takes an optional last pool of groups (`lastToGo`, empty by default) whose oldest entry goes only when the first two
pools are empty, and reports how many it dropped from that pool as `trimmed`. `fitRestore` passes every group but the goal and adds
`trimmed` to the left-out count. The handoff passes nothing, so its text and its `too-large` answer are byte-for-byte what they were.
The two differ on purpose: a handoff goes to another agent that must not lose a need without knowing, and refuses instead; a restore
goes back to the agent that did the work, and its newest needs and decisions are worth more than an empty answer. The left-out line
and the opening sentence already tell it to check the worktree.

### D3. Owner-only files where they are made, owner-only folder where the daemon lives

`openDatabase` creates the folder at 0700 and, right after `connect`, sets the file and any existing `-wal` and `-shm` to 0600;
SQLite creates later write-ahead files with the database file's mode, so they follow. `backUp` sets the copy to 0600 before the
rename. `openStateAt` sets tab-recap's state folder to 0700 when it is not, before anything else is opened, which also covers the
rollback points, the desktop archive and the kept inputs without touching each writer. A reader open (`openReader`) changes no mode:
it is not the owner's process.

## Risks

- A user who reads the store from another account (a backup job running as another user) loses access. The store holds
  transcripts' gist and prompts; owner-only is the safe default, and the README says how to widen it.
- Dropping old needs from a restore can hide an old question that still waits. The column, the expanded view and the handoff still
  show every open need; the restore says how many notes it left out.

## Hand-written pieces kept

None new. `chmodSync` and `statSync` are `node:fs` built-ins.
