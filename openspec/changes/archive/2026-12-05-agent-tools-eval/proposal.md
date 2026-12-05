# Proposal: two operator scripts measure the agent tools and the proposal review

## Why

Change 2 (`agent-recap-tools`) gave the agent two read tools and two proposal tools. Change 3 (`change-feed`) tells the agent what
changed. All of this is off by default. Nobody knows yet if the tools help an agent recall its earlier work after a compaction.
Nobody knows yet which model should review the proposals. The defaults must move only on a recorded measurement. This change adds
the scripts and the pre-registration, so the operator can run the measurement and read the answer.

## What changes

- `bin/recall-eval.ts`: the operator script for recall. It cuts real Claude transcripts at their compaction boundary. A GPT labeller
  drafts questions. A Claude subject answers them in three arms: A has the compaction text only, B adds the restore text, C adds the
  tools. A GPT judge grades the answers and does not know the arm.
- `bin/review-eval.ts`: the operator script for the proposal review. It runs the review of each model and effort on a corpus of
  labelled cases and scores the verdicts against the gold verdicts.
- `src/eval/agent/`: the pure parts (cuts, questions, arms, the tool loop, the judge, the metrics).
- `src/adapters/eval/`: the files, the `--out` guard, the replay of a cut and the cut source.
- `test/fixtures/agent-eval/`: 12 synthetic review cases and one mock transcript with a compaction boundary.
- `experiments/EXP-005-agent-tools/`: `PREREG.md`, `manifest.yaml` and the record. The decision rules are frozen there.
- `tab-recap/CONTEXT.md`: the nouns Recall item, Arm, Review case and Gold verdict.
- The open task "operator full run, then the `TAB_RECAP_AGENT_TOOLS` and review defaults" moves to
  `openspec/changes/tuning-defaults-measured/tasks.md`.

## Out of scope

- The full run. It costs money and uses real transcripts. The operator runs it later.
- Any default. `TAB_RECAP_AGENT_TOOLS` and the review model stay as they are until the run and its decision rule say otherwise.
- A real MCP session. The tool loop in the eval is text (see the design risks).
- Entries in `COMMAND_TABLE`. The scripts are operator scripts like `bin/autocompact-*`.
- Changes to the proposal review, the tools or the limits of the agent contract.
- Codex or OpenCode as the subject.

## Changelog label

`changelog::internal`
