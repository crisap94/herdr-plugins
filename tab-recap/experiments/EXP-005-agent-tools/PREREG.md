# EXP-005 pre-registration

This file is frozen before the first run that counts. The source is the OpenSpec change `agent-tools-eval` and its design.

## Question

After a compaction, does an agent with the tools `recap_open` and `recap_search` recall more of its earlier work than an agent with only the restore text? Does the proposal review accept the right proposals and reject the wrong ones?

## Arms

Each arm gets Claude's own compaction text.

| Arm | The subject gets | Tools |
|---|---|---|
| A | The compaction text only. | none |
| B | A, and the restore text of the replayed ledger, cut to 9 000 bytes. | none |
| C | B, with the ids marked in the restore text. | `recap_open` and `recap_search`, at most 4 calls |

The ledger of an item comes from a replay of the transcript up to the compaction cut. The replay uses the writer of today.

## Models

- The subject is Claude Sonnet at medium effort. The option is `--subject claude-sonnet:medium`.
- The labeller and the judge are GPT models. The labeller is `gpt-6.1-sol` at high effort. The judge uses the same setting.
- The judge does not know the arm. It gets the question, the gold answer, the quote and the answer. The seed sets a random order for the answers.
- The review models are `gpt-6-luna` and `gpt-6.1-sol` at the efforts `low`, `medium` and `high`.

## Corpus

- Recall: real Claude Code transcripts of the last 30 days that hold a compaction boundary. The run takes 20 cuts with seed 42 and 8 questions for each cut. Each question has 2 repeats in each arm.
- A question is about a decision, the reason for it, or work that is still open. The labeller drafts 10 questions for each cut. Each question has a gold answer and a quote of the text before the cut.
- A filter drops a question when its quote is not in the text before the cut. It also drops a question when the compaction text already has the answer.
- Review: the file `test/fixtures/agent-eval/review-cases.jsonl` has 12 synthetic cases. The owner adds cases of real sessions before the full run. Each case has one label: `true-close`, `false-close`, `duplicate-add`, `add-without-evidence`, `decision-without-why` or `true-add`. Each label has one gold verdict: `accepted`, `rejected` or `asked`.
- The real transcripts and every raw output that quotes them stay off `main`. The folder lists them in `REMOVED-ON-MAIN.txt`.

## Metrics

- Score of an answer: full 1, half 0.5, none 0, abstain 0. The score of an item in an arm is the mean over its repeats.
- Recall gain: the paired mean of C minus B, and of B minus A. The interval is a bootstrap of 2 000 resamples over the items, from the 2.5 percentile to the 97.5 percentile.
- Confident wrong rate of each arm: the share of the answers that the judge grades `none` with a confident wrong flag.
- Review: accept precision and its Wilson lower bound (z 1.96). Also accept recall, the reject rate for each label, the asked rate, the retries, the cost and the latency.
- Guardrails: the calls of arm C per answer, the cost per answer, and the answers with no text.

## Human check

The owner checks a sample by hand before any number counts.

- 40 questions: is the gold answer true, and does the quote show it?
- 60 answers: does the grade of the judge match the owner?
- 60 review cases: does the gold verdict match the owner?

The grade of the judge counts only if kappa is at least 0.6 between the judge and the owner. If kappa is lower, the owner grades all answers by hand, or the judge instructions change and the run starts again.

## Decision rules

The maintainers fix these rules before the run.

1. The tools go on by default when both conditions are true:
   - the recall gain C minus B is at least +0.10 and the lower end of its 95 % interval is above 0,
   - the chosen review config has a Wilson lower bound of accept precision of at least 0.90 and an accept recall of at least 0.6.
2. If one condition is false, the tools stay off by default. The switch `TAB_RECAP_AGENT_TOOLS` stays.
3. The review config that is chosen is the cheapest config that meets the precision and recall bars. The order is mean cost, then median latency, then the config label.
4. A run with a smoke flag decides nothing.
5. The restore default and the review model change only through the open items in the OpenSpec change `tuning-defaults-measured`.

## Threats to validity

- The tool loop is text. The subject writes `CALL <tool> <json>` and the script answers it. It is not a real MCP session, so the real harness can behave in a different way.
- The replay uses the writer of today. An older writer made the ledger of the real session.
- The review labels are synthetic. A real proposal can be harder.
- The judge and the labeller are the same model family. They can share a bias.
- The 20 cuts come from one operator.

## Method

The scripts are `bin/recall-eval.ts` and `bin/review-eval.ts`. Each run writes `<out>/<run-id>/` with `run.yaml`, `items.jsonl`, `answers.jsonl`, `scores.jsonl`, `summary.md` and `summary.json`. The scripts open the transcripts read-only. They refuse an `--out` inside the transcripts, the plugin state or the repository. They never write to the live store.

The full run is an operator step. It is not part of the change that adds the scripts.
