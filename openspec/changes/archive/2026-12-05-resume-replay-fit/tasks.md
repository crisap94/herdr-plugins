## 1. Moved transcript

- [x] 1.1 `CursorCarry.cursorFor` carries the furthest cursor of another path of the same agent. It does not use the in-memory map.
- [x] 1.2 The Claude reader's `carry` accepts a gone old file with the same base name. The new file is long enough and a line ends at the cursor.
- [x] 1.3 Tests in the `session-ledger` package and in `tab-recap` hold the scenarios.

## 2. Restore and skills

- [x] 2.1 With the tools on, the first restore after a clear or a resume passes the short ids and the tools line.
- [x] 2.2 `working-memory` shows each change line as the feed writes it. `troubleshoot` gives the full status command and the restart.
- [x] 2.3 Tests in `tab-recap/test/hooks/change-feed.test.ts` and `tab-recap/test/agent/skills.test.ts` hold the scenarios.
- [x] 2.4 `docs/claude-md-section.md` ships the `CLAUDE.md` section. `llms.txt` step 9c, the README and the guide install it.

## 3. Gates and archive

- [x] 3.1 `bash gates/run.sh lint` and `bash gates/run.sh test` pass in `packages/session-ledger/` and `tab-recap/`.
- [x] 3.2 Run `openspec archive resume-replay-fit` in the same merge request.
