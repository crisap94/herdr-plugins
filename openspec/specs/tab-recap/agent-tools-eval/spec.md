# tab-recap/agent-tools-eval Specification

## Purpose

Two operator scripts measure if the agent tools help a compacted session recall its earlier work, and which model reviews the agent's
proposals best. The scripts never touch the live setup and never decide a default.

## Requirements

### Requirement: The recall eval compares three arms on real compaction cuts

`bin/recall-eval.ts` SHALL cut each Claude transcript at its compaction boundary and ask a Claude subject the same questions in three
arms. Each arm SHALL get Claude's compaction text. Arm A SHALL get nothing else. Arm B SHALL also get the restore text of the replayed
ledger, cut to 9 000 bytes. Arm C SHALL get what B gets and the tools `recap_open` and `recap_search`, with at most 4 calls.

#### Scenario: Three arms on one cut

- **WHEN** the script runs on a transcript with one compaction boundary, three kept questions and one repeat
- **THEN** it SHALL write 9 answers, 3 for each arm, and 9 scores

#### Scenario: The tool answers are the relay's answers

- **WHEN** the subject of arm C calls `recap_search` or `recap_open`
- **THEN** the result text in its next prompt SHALL be byte for byte the text that `AgentTools.handle` gives for the same facts
- **AND** the script SHALL NOT offer the proposal tools

#### Scenario: A fifth call

- **WHEN** the subject asks for a call after it made 4
- **THEN** the loop SHALL stop with no answer and the answer SHALL record why

### Requirement: A question must be answerable from the text before the cut and not from the compaction

The script SHALL drop a drafted question in any of three cases. Its quote is not in the text before the cut. The compaction text
already holds the gold answer or the quote. The question repeats an earlier one.

#### Scenario: An invented quote

- **WHEN** the labeller drafts a question whose quote is not in the transcript
- **THEN** the script SHALL drop it and no arm SHALL be asked it

#### Scenario: Answered by the compaction

- **WHEN** the gold answer of a drafted question is already in the compaction text
- **THEN** the script SHALL drop it

### Requirement: The judge does not know the arm

The judge SHALL get the question, the gold answer, the quote and the answer, and SHALL NOT get an arm id. The order of the answers
SHALL follow a seeded shuffle. The judge SHALL grade each answer full, half, none or abstain, and SHALL flag a wrong answer that states
its claim with no doubt.

#### Scenario: What the judge reads

- **WHEN** the judge grades an answer
- **THEN** its input SHALL hold exactly the keys question, gold_answer, evidence and answer

### Requirement: The recall metrics pair the arms by item

The summary SHALL give, for each arm, the mean score, the confident wrong rate and the abstain rate. It SHALL give the paired mean of
C minus B and of B minus A over the items. Each mean SHALL have a 95 % bootstrap interval of 2 000 resamples from the seed. It SHALL state if
the tools gain rule holds: a mean gain of at least +0.10 and a lower interval end above 0.

#### Scenario: A gain from the tools

- **WHEN** arm C answers 3 items right that arm B answers right 2 times and wrong with confidence once
- **THEN** the summary SHALL give C minus B as +0.333 over 3 items and SHALL give a confident wrong rate of 0.333 for arm B

#### Scenario: The same seed

- **WHEN** the metrics run twice on the same scores with the same seed
- **THEN** the intervals SHALL be equal

### Requirement: The review eval runs the daemon's review on labelled cases

`bin/review-eval.ts` SHALL read a corpus of labelled cases. Each case SHALL have one label (`true-close`, `false-close`, `duplicate-add`,
`add-without-evidence`, `decision-without-why` or `true-add`) and one gold verdict. For each model and effort the script SHALL run the
review with the document and the answer reader of the daemon, with one repair retry.

#### Scenario: A corpus line that is not a case

- **WHEN** the corpus has a line that is not a case
- **THEN** the script SHALL name the line and exit with code 3, and SHALL NOT ask a model

#### Scenario: A repair retry

- **WHEN** a model answers a case with text that is not a verdict
- **THEN** the script SHALL ask once more with the daemon's repair document and SHALL count one retry

### Requirement: The review summary scores each config against the gold verdicts

The summary SHALL give, for each config, the accept precision with its Wilson lower bound and the accept recall. It SHALL give the
reject rate and the asked rate for each label. It SHALL give the retries, the cost and the latency.

#### Scenario: A config that accepts a wrong proposal

- **WHEN** a config accepts 60 proposals of which 40 are right
- **THEN** its accept precision SHALL be 0.667 with a Wilson lower bound of 0.541, and it SHALL NOT meet the bar

### Requirement: The winner is the cheapest config that meets the bar

A config SHALL meet the bar when two conditions hold. The Wilson lower bound of its accept precision SHALL be at least 0.90. Its
accept recall SHALL be at least 0.6. The winner SHALL be the config that meets the bar with the lowest mean cost. Equal cost SHALL give the lower median latency, then
the lower config label. When no config meets the bar the summary SHALL name no winner.

#### Scenario: Three configs meet the bar

- **WHEN** three configs meet the bar with mean costs of 0.005, 0.01 and 0.05
- **THEN** the winner SHALL be the one with 0.005

### Requirement: The scripts cannot reach the live setup

Each script SHALL exit with code 2 and SHALL create nothing when `--out` is inside the transcript root, the plugin state folder or the
repository. This SHALL also hold through a symbolic link. A script SHALL open transcripts read-only and SHALL write only under `--out`. The scratch
store of a replay SHALL be under `<out>/scratch/` and SHALL be deleted when the replay ends.

#### Scenario: A forbidden out folder

- **WHEN** `--out` is a folder inside the plugin state folder
- **THEN** the script SHALL exit with code 2, name the place, ask no model and create no folder

#### Scenario: A run leaves the transcripts as they were

- **WHEN** the recall eval ends
- **THEN** the transcript file SHALL have the same SHA-256 as before and no new file SHALL exist beside it

### Requirement: Each run records its provenance and can resume

Each run SHALL write `<out>/<run-id>/` with `run.yaml` (the commit, the command, the models and the SHA-256 of the corpus),
`items.jsonl`, `answers.jsonl`, `scores.jsonl`, `summary.md` and `summary.json`. With `--resume` the recall eval SHALL continue the
newest run folder and SHALL ask no model for an item, answer or grade it already holds. With `--smoke` the recall eval SHALL use
2 cuts, 3 questions and 1 repeat. With `--smoke` the review eval SHALL use 2 configs on the first 12 cases.

#### Scenario: Resume

- **WHEN** a finished recall run runs again with `--resume`
- **THEN** it SHALL make no model call and SHALL keep one run folder

### Requirement: The scripts are not user commands

The scripts SHALL NOT be entries of `COMMAND_TABLE`.

#### Scenario: The command table

- **WHEN** a reader lists the command table
- **THEN** it SHALL hold no entry named `recall-eval` or `review-eval`
