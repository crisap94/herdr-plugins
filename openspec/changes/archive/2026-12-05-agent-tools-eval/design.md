# Design: two operator scripts measure the agent tools and the proposal review

## Context

| Fact | Where |
| --- | --- |
| A Claude transcript marks a compaction with a `compact_boundary` line, then a user line with `isCompactSummary` that holds Claude's own compaction text | `src/adapters/transcripts/claude/rows.ts` (`extractClaudeOf`) |
| `replayFile` replays a transcript into a scratch ledger with the writer of today | `src/recap/application/replay.ts` |
| The restore text fits `HOOK_LIMITS.contextBytes` (9 000 bytes) and can mark each fact with its short id | `restoreTextOf`, `src/recap/application/agent-restore-ids.ts` |
| The tools answer through `AgentTools.handle` over an `AgentLedger` | `src/recap/application/agent-tools.ts` |
| The review builds its document with `reviewInput` and reads the answer with `readAnswer` | `src/recap/application/proposal-review-input.ts`, `proposal-review-answer.ts` |
| The labeller runs GPT through the harness library with a slot pool and retries | `src/adapters/experiment/labeller.ts` |
| A headless harness run has tools off (`TOOLS_OFF`) | `src/adapters/harness/library.ts` |

## Decisions

### D1. Three arms, each with the compaction text

Every arm gets Claude's own compaction text, because a real session has it. A gets that text only. B adds the restore text of the
replayed ledger, cut to 9 000 bytes, as the compaction hook does. C adds the same restore text with its short ids, and the tools
`recap_open` and `recap_search` with at most 4 calls. The gain of the tools is C minus B. The gain of the restore is B minus A.

### D2. Questions come from the text before the cut, and a filter checks them

For each cut the labeller drafts 10 questions about decisions, their reasons and open work. Each has a gold answer and a verbatim quote.
A deterministic filter drops a question when its quote is not in the text before the cut. It also drops a question when the
compaction text already holds the answer, or the quote. The filter needs no model, so a bad draft cannot pass it.

### D3. The judge is GPT and does not know the arm

The judge gets the question, the gold answer, the quote and the answer. It gets no arm id. A seeded shuffle sets the order. It
gives 1, 0.5 or 0, or it abstains, and it flags an answer that is wrong and confident. The owner checks 40 questions, 60 answers
and 60 review cases by hand. The judge counts only where kappa with the owner is at least 0.6.

### D4. The tool loop is text, and the answers are the relay's answers

The subject writes `CALL <tool> <json>` on one line. The script calls `AgentTools.handle` over an in-memory ledger of the replayed
facts and puts the raw result text in the next prompt. The answers are byte for byte the answers the relay gives for the same facts.
The script does not offer the proposal tools, and this ledger refuses a proposal.

### D5. The replay is a pure function of the cut

The script writes the text before the cut into the scratch folder and replays it with the writer of today. The scratch store lives in
`<out>/scratch/`. The script deletes it at the end of each replay. The live store is never opened.

### D6. The review corpus has labels, and the winner rule does not change

Each case has a label and a gold verdict: `true-close` and `true-add` are `accepted`. `false-close` and `duplicate-add` are
`rejected`. `add-without-evidence` and `decision-without-why` are `asked`. A `decision-without-why` case gives a why that the
turns do not support: a decision with no why at all is refused by `decisionRefusal` before any review, in the product and in the
script alike, so it is scored `rejected` with no model call. The script runs `reviewInput` and `readAnswer` for each
model and effort, with the one retry of `ProposalReview` after a bad answer. A config meets the bar in two cases together. The Wilson lower bound of
its accept precision is at least 0.90. Its accept recall is at least 0.6. The winner is the cheapest config that meets the bar. The order is
mean cost, then median latency, then the config label.

The repeats of a case are not independent trials. The script first gives each case one verdict for each config. That verdict is the
verdict that more than half of the repeats of the case give. A tie gives no verdict. A split with no verdict above half gives no
verdict. A majority of unreadable answers gives no verdict, and no verdict counts as not accepted. The script then counts the cases, not the calls: accepted by the
model, accepted right, gold accepted, precision, the Wilson lower bound and recall. The asked rate and the share rejected for each label
also count cases. The counts that belong to a call stay per call: retries, unreadable answers, cost and latency. The summary also gives
the repeat agreement of each config, which is the share of the cases whose repeats all give the same verdict. Ten repeats of one case
give the same precision and Wilson bound as that case once. A corpus with fewer than 35 accepted cases cannot meet the bar. The Wilson lower
bound of 35 right accepts out of 35 is the first one at or above 0.90.

The script checks the table of labels and gold verdicts when it reads the corpus. A case whose gold differs from the table is a corpus
error. The script names the file and the line, exits with code 3 and runs nothing.

The recall bootstrap already treats a question as one unit. It averages the repeats of a question in one arm first. It pairs the arms
inside the question. It resamples the questions, not the answers. A test holds this.

### D7. The scripts cannot hurt the live setup

Each script refuses an `--out` inside the transcript root, the plugin state folder or the repository. It opens transcripts read-only.
It writes `run.yaml` (commit, command, models, corpus hash), `items.jsonl`, `answers.jsonl`, `scores.jsonl`, `summary.md` and
`summary.json` under `<out>/<run-id>/`. A run resumes with `--resume` and asks no model for what it already holds. `run.yaml` records the
parameters that define the corpus on one `params:` line. The recall eval records root, days, cuts, questions, repeats, subject, judge,
seed, merge turns and smoke. The review eval records the SHA-256 of the corpus, the models, the efforts, the repeats and smoke. The
review eval has no `--resume`. With `--resume` the recall eval compares its parameters with those of the newest run. When one differs, or
when the newest run records none, it exits with code 2, names the differing parameter, and writes nothing. When all are equal it
keeps the original provenance and appends one `resumed_<n>` line to `run.yaml`. `--smoke` runs
2 cuts, 3 questions and 1 repeat (recall), or 2 configs on the 12 fixture cases (review).

### D8. Operator scripts, not commands

The scripts live in `bin/` like `bin/autocompact-*`. They are not in `COMMAND_TABLE`, so no user-facing command appears.

## Hand-written pieces and why no built-in fits

| Piece | Why no built-in fits |
| --- | --- |
| The bootstrap interval and the Wilson bound (`metrics.ts`) | The repository has no statistics module for them, and the change adds no runtime package. `src/experiment/stats.ts` has other measures only. |
| The YAML writer for `run.yaml` (`run-files.ts`) | The type declarations of the plugin do not expose `Bun.YAML`. A value in JSON quotes is valid YAML, so the writer is a few lines. |
| The text tool loop (`tool-loop.ts`) | A headless harness run has tools off, and a real MCP session needs a live daemon. The loop gives the subject the same tool answers with no process. |
| The `--out` guard (`out-dir.ts`) | Node has no check for "inside this folder, after links resolve". |
| The cut finder (`cut.ts`) | `extractClaudeOf` reads entries and notes, but nothing splits a transcript at its compaction boundary. |
| The argument parser | None. It uses `node:util` `parseArgs`. |

## Risks

- The text loop is not real MCP use. A real harness can call the tools in another way, or call more or fewer times. The result of
  arm C is an estimate for that harness, not a measure of it.
- The replay uses the writer of today. An older writer made the ledger of the real session. So arms B and C can see better or worse
  facts than the real agent saw.
- The review labels are synthetic. A real proposal can be harder, so a config that meets the bar here can fail on real sessions.
- The labeller and the judge are the same family. A shared bias can raise the scores. The human check limits this.
- A smoke run has too few items to decide anything.
- The synthetic corpus has 12 cases. With the rule of one verdict for each case, no config can meet the precision bar on 12 cases. The owner adds real cases before the full run, at least 35 that a config can accept.
