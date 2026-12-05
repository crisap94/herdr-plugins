# Tasks: lanes on other machines

Paths are under `tab-recap/`.

## 1. Vocabulary and guard

- [x] 1.1 Add the terms **Machine**, **Remote lane** and **Remote recap** to `CONTEXT.md`.
- [x] 1.2 Add `domain/remote-lane.ts`: one parser and one domain type. Verify: `test/remote-recaps.test.ts` pins the split at the last slash.
- [x] 1.3 Keep remote lanes out of the lanes of the roster, the session lookup, the screen read and the agent prompts. Verify: `test/remote-lane-guard.test.ts` and `e2e-122`.

## 2. Remote recap source

- [x] 2.1 Add the port `RemoteGui`, the adapter on the herdr-core link (`file.read` with `on`, paged) and the fake `test/fakes/remote-gui.ts`.
- [x] 2.2 Add `RemoteRecaps`. It reads the index and reads a tab when `at` changed. It runs one read at a time for each machine, with a timeout and a 60 second timer. It logs one line for a document that does not parse.
- [x] 2.3 Add the setting `TAB_RECAP_REMOTE_GUI_DIR` to the settings, the example configuration and the reference.

## 3. Merge and publish

- [x] 3.1 Add the optional lane field `machine` to the type, the version 2 schema and the tab parser.
- [x] 3.2 Merge the remote recap into the document and the index row, for a tab of only remote lanes and for a mixed tab.
- [x] 3.3 Keep the last good document and add one warning when a machine cannot be read. Add the English and Spanish messages.

## 4. Mod

- [x] 4.1 Draw the machine tag on a remote lane. Verify: `test/gui/machine-tag.test.ts`.

## 5. Documentation

- [x] 5.1 Add the section "Lanes on other machines" to `docs/REFERENCE.md` and `GUIDE.md`. Run the STE linter on both sections.

## 6. Verification

- [x] 6.1 From `tab-recap/`: `bash gates/run.sh lint` and `bash gates/run.sh test` pass.
- [ ] 6.2 Real herdr (automated, see `CONTRIBUTING.md` "Real-herdr proofs"). Use one added machine, a scratch daemon on each machine and one throwaway lane on the remote one. Verify: the laptop view shows the recap of that lane with the machine tag, and the merge request holds the log lines and the timings.

## 7. Archive

- [ ] 7.1 When every other task is done, run `openspec archive remote-lanes` in the same merge request as the last task. Verify: `openspec validate --specs --strict` passes.
