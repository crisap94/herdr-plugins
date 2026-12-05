# Tasks: two operator scripts measure the agent tools and the proposal review

Paths are under `tab-recap/`. No test makes a model call or runs a real `claude`, `codex` or `opencode` process. Every group ends with
`bash gates/run.sh lint` and `bash gates/run.sh test` passing.

## 1. Change

- [x] 1.1 This change (proposal, design, tasks, `specs/tab-recap/agent-tools-eval/spec.md`) and the nouns in `CONTEXT.md`.
  Verify: `openspec validate agent-tools-eval --strict` passes.
- [x] 1.2 Gates: `bash gates/run.sh lint` and `bash gates/run.sh test` pass.

## 2. The pure parts

- [x] 2.1 `src/eval/agent/` holds the cuts, the questions and the filter, the arms, the tool loop and the tool desk, the judge and
  the metrics. It also holds the review corpus, the review run and the reports. Verify: `test/agent-eval-metrics.test.ts` and `test/agent-eval-tool-loop.test.ts`.
- [x] 2.2 Gates: `bash gates/run.sh lint` and `bash gates/run.sh test` pass.

## 3. The adapters and the scripts

- [x] 3.1 `src/adapters/eval/`: the `--out` guard, the run files, the cut source and the replay of a cut. `scratchStoreIn` in
  `src/adapters/db/scratch.ts`. Verify: `test/agent-eval-out-dir.test.ts`.
- [x] 3.2 `bin/recall-eval.ts` and `bin/review-eval.ts`, with `bin/eval-arguments.ts`, `bin/eval-world.ts` and `bin/eval-real.ts`.
  Verify: `test/agent-eval-recall.test.ts` and `test/agent-eval-review.test.ts` run each script in process on mock data.
- [x] 3.3 Gates: `bash gates/run.sh lint` and `bash gates/run.sh test` pass.

## 4. The pre-registration

- [x] 4.1 `experiments/EXP-005-agent-tools/` (`PREREG.md`, `manifest.yaml`, `README.md`) and its row in `experiments/README.md`.
  Verify: `ste-lint.py` finds no hard finding.
- [x] 4.2 The open item "operator full run, then the `TAB_RECAP_AGENT_TOOLS` and review defaults" moves to
  `openspec/changes/tuning-defaults-measured/tasks.md` as group 4. Verify: that file holds it, and this file holds no operator task.
- [x] 4.3 Gates: `bash gates/run.sh lint` and `bash gates/run.sh test` pass.

## 5. Archive

- [x] 5.1 Run `openspec archive agent-tools-eval` in the merge request that closes the last task. Do it after every other task and the
  gates pass. The operator's full run is not part of this change: group 4 of `tuning-defaults-measured` holds it.
- [x] 5.2 Gates: `bash gates/run.sh lint` and `bash gates/run.sh test` pass.
