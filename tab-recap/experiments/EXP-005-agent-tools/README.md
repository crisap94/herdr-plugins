# EXP-005 · Do the agent tools help a compacted session recall, and does the review judge the proposals well?

| Field | Value |
|---|---|
| Status | planned |
| Decision | pending: decides if `TAB_RECAP_AGENT_TOOLS` is on by default, and which review model runs |
| Owner | the operator |
| Dates | scripts built 2026-12-05, full run not started |
| Parent | OpenSpec change `agent-tools-eval`, and an open item in `tuning-defaults-measured` |
| Links | [`PREREG.md`](PREREG.md), [`manifest.yaml`](manifest.yaml) |

## Question and hypothesis

Question: does an agent that has `recap_open` and `recap_search` recall more of its earlier work after a compaction than an agent that has only the restore text?

- H1 holds if the recall gain C minus B is at least +0.10 and the lower end of its 95 % interval is above 0. Otherwise H1 fails.
- H2 holds if one review config has an accept precision Wilson lower bound of at least 0.90 and an accept recall of at least 0.6. If no config meets both bars, H2 fails.

## Method

The pre-registration holds the method, the arms, the metrics and the decision rules: see [`PREREG.md`](PREREG.md). The scripts are `bin/recall-eval.ts` and `bin/review-eval.ts`.

## Runs

| Run | Status | What changed | Outcome |
|---|---|---|---|
| none yet | planned | the owner runs the smoke commands, then the full run | |

## Results

None yet.

## Anomalies and threats to validity

See the threats in [`PREREG.md`](PREREG.md).

## Interpretation and decision

Pending.

## Next steps

1. Run the two smoke commands in `manifest.yaml`.
2. Verify by hand 40 questions, 60 answers and 60 review cases.
3. Run the full eval.
4. Apply the decision rules and move the result into `tuning-defaults-measured`.

## Reproducibility checklist

- [ ] Code commit recorded for every run
- [ ] Corpus versioned and hashed
- [ ] Exact commands in every `run.yaml`
- [ ] Resource limits and host recorded
- [ ] Raw outputs kept, not only summaries
- [ ] Invalid runs kept and explained
- [ ] Known limitations stated
