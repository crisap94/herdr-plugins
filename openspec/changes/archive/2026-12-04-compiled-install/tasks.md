# Tasks: tab-recap runs from a Bun binary compiled at install, with source as the fallback

Paths are under `tab-recap/` unless they start with `openspec/` or `ci/`. Each numbered group is its own commit. Every group ends with
the plugin gates passing (`bash gates/run.sh lint` and `bash gates/run.sh test`, from `tab-recap/`). No test starts a process, runs a real
`claude`, `codex`, `opencode` or `herdr`, or calls a model: the run script, the compiled binary and its fallbacks are exercised by `ci/install-smoke.sh`.

## 1. The change and its words

- [x] 1.1 This change (proposal, design, tasks, `specs/tab-recap/compiled-install/spec.md`), the `CONTEXT.md` nouns **Compiled
      binary**, **Run script**, **Build stamp**, **Plugin root** (and the **Launcher** row, which now says who runs it), and
      `openspec/config.yaml`'s context line. Verify: the vocabulary step of `gates/run.sh lint` passes. `openspec validate compiled-install --strict` is left to where the CLI is installed (it is not on the machine that wrote this change).
- [x] 1.2 Gates: `bash gates/run.sh lint` and `bash gates/run.sh test` pass.

## 2. One lookup and one line

- [x] 2.1 `src/host/install.mjs` and `install.d.mts`: `installOf`, `ownLine`, `runLine`, `handOverLine`, `launcherOf`. Verify:
      `test/compiled-install.test.ts` (the root and the mode of a source and a compiled process; the version read from a compiled root;
      the lines of both modes).
- [x] 2.2 The source-relative lookups use it: the plugin version, the daemon spawn (`ensureDaemon` takes a `line`), the command
      launcher of the column (`src/column/command.ts` is removed), the `pane` command, the self-roll's own launcher and its waiter, the
      column relay's root and its in-place `execve`. Verify: the existing e2e tests of the daemon start and takeover pass with `line`;
      `test/entries-seams.test.ts` and `test/pane/relay.contract.test.ts` assert the line; the closure test admits `src/host/install.mjs`
      and nothing else outside `src/pane` and `src/wire`.
- [x] 2.3 `slotDefault` and the `hooks` command read a static map. Verify: `test/command-table.test.ts` (a slot decides its default by
      `defaultOn`; the map names every slot of the daemon).
- [x] 2.4 The process table counts `<binary> launch daemon` as the daemon. Verify: `test/stop-marker.test.ts` and
      `test/contracts/process-table.contract.test.ts`.
- [x] 2.5 Gates: `bash gates/run.sh lint` and `bash gates/run.sh test` pass.

## 3. The binary and its run script

- [x] 3.1 `bin/compiled.ts` and `bin/dispatch.ts`: one entry for the four launch kinds and the command line. Verify:
      `test/compiled-install.test.ts` (each kind loads its own root; an unknown kind is a usage error and loads nothing).
- [x] 3.2 `bin/build.ts`: atomic compile, the stamp, the fingerprint, the idempotent re-run, the soft exit. `dist/` is git-ignored. Verify:
      `test/compiled-install.test.ts` (stamp lines, no temporary file, no compile over unchanged inputs, a failure removes the stamp, soft exit 0 and plain exit 1).
- [x] 3.3 `bin/run.ts` and the manifest: every command, event, action and pane starts `bun bin/run.ts`, and a second `[[build]]` entry runs
      `bun bin/build.ts --soft`. Verify: `test/manifest-actions.test.ts` and `test/launchers.test.ts` (the manifest's commands, the
      launch kinds, the two build entries); `test/compiled-install.test.ts` (the run script's decisions on injected ports); the run script runs the binary,
      then the source after an edit, `TAB_RECAP_FROM_SOURCE=1`, a missing stamp and a different version, by hand and in 4.2.
- [x] 3.4 Gates: `bash gates/run.sh lint` and `bash gates/run.sh test` pass.

## 4. Docs and CI

- [x] 4.1 README, GUIDE and REFERENCE: the install, the development path (`herdr plugin link`, `bun bin/build.ts`,
      `TAB_RECAP_FROM_SOURCE`), the troubleshooting line for a slow start, and `CLAUDE.md`'s layout. Verify: the links test passes.
- [x] 4.2 `ci/install-smoke.sh` builds the binary, runs `status` through `bin/run.ts` and checks the binary, the version, and each fallback.
      Verify: the script passes on a committed checkout (run locally on the branch's commit).
- [x] 4.3 Gates: `bash gates/run.sh lint` and `bash gates/run.sh test` pass.

## 5. Left to the owner

- [ ] 5.1 On a real herdr: `herdr plugin link` or `install` this branch; confirm both `[[build]]` entries run, `dist/tab-recap` and its stamp
      appear, a key binding starts the binary (`status`'s `bun` line names it), and the daemon, a column, the settings and the compaction
      popup start from it. Break the compile on purpose (a syntax error in `bin/compiled.ts`) and confirm the install still ends and the plugin
      runs from source. Confirm herdr runs a build step with the plugin root as its working directory.
- [ ] 5.2 On a real herdr: update the plugin from a compiled install to a newer one and confirm a running column re-execs and the
      daemon rolls to the new install's binary.

## 6. Archive

- [x] 6.1 Archive this change in this merge request once every task above except the owner's 5.x is checked and the gates pass: the folder
      moves to `openspec/changes/archive/2026-12-04-compiled-install/` and the delta becomes `openspec/specs/tab-recap/compiled-install/spec.md`
      with its Purpose. Done by hand, as the `openspec` CLI is not installed here. Verify: `openspec validate --specs --strict` is left to where the CLI is
      installed; the new main spec has a Purpose and no TBD.
- [x] 6.2 Gates: `bash gates/run.sh lint` and `bash gates/run.sh test` pass.
