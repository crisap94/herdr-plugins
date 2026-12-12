---
id: R-2026-12-11-01
name: "Start-up of a CLI call before the thin client"
question: "How long does a tab-recap CLI call that needs no daemon take from process start to exit today, for the compiled binary and for the source path?"
date: 2026-12-11
owner: "API-6s builder (Claude Sonnet 5.5)"
method: benchmark
status: concluded
superseded_by: null
confidence: medium   # why: 40 rounds per cell, a stable ranking and paired before and after runs under one host state, but the host was loaded (load 53 at the baseline, slow process start later), so absolute times are inflated and no served call was measured
informs: [openspec/changes/daemon-api design D8 (190 ms figure), tasks 7.1 and 7.6, API-6v]
tags: [cli, startup, performance, daemon-api]
time_box: planned 1h, actual about 1h
review_by: null
---

# Start-up of a CLI call before the thin client

## Question

How long does a tab-recap CLI call take from process start to exit today, before the thin client of the daemon-api change? Only words that need no daemon are measured. They are a usage error, `status` and `refresh`.

Why now: design D8 of the daemon-api change says the whole source tree costs "about 190 ms" per call. It sets a target of tens of milliseconds. Task 7.1 asks for a measured baseline. API-6v reruns the same script after MR 6 and compares.

## Method

**Protocol (written before collecting).**

- Candidates (all from `tab-recap/` at commit `4d02fc87`, plugin version 3.21.0, branch `track/API-6s-cli-startup-study`):
  - `compiled-via-run`: `bun bin/run.ts <word>` with a fresh binary at `dist/tab-recap`. `run.ts` finds the binary and spawns it. This is the path that `herdr-plugin.toml` uses (`command = ["bun", "bin/run.ts", ...]`) when the binary is fresh.
  - `compiled-direct`: `dist/tab-recap <word>`. This is the part of the compiled path after `run.ts` hands over. The difference to `compiled-via-run` is the cost of the Bun launcher.
  - `source-via-run`: `TAB_RECAP_FROM_SOURCE=1 bun bin/run.ts <word>`. `run.ts` loads `bin/tab-recap.mjs`, which imports `bin/tab-recap.ts`, in the same process. This is the path when no fresh binary exists.
  - `floor-bun-empty`: `bun -e 0`. This is the cost of Bun alone, so the other rows can be read without it.
- Words:
  - `usage-error`: `no-such-word`. Exit code 2.
  - `status`: exit code 0. It reads local files only.
  - `refresh`, with `HERDR_TAB_ID` set: exit code 1. The state store does not exist in the sandbox. The command opens the store, finds it empty and prints "the state store is at v0 ... start the daemon". It does not start the daemon.
- Isolation: every call runs with a clean environment (`PATH` to Bun, `HOME`, `HERDR_PLUGIN_CONFIG_DIR`, `HERDR_PLUGIN_STATE_DIR`, `TAB_RECAP_STATE` and `XDG_RUNTIME_DIR` inside one fresh temporary folder, `HERDR_TAB_ID` for `refresh`). No variable of the real herdr, daemon or config reaches the call. No real config file is read. The script refuses to run when a word list holds a word that can start a daemon (`start`, `startup`, `ensure`, `toggle`, `column`, `columns`, `show`, `configure`, `compact`, `handoff`).
- Timing: `Bun.spawnSync` wrapped by `performance.now()`. All 12 cells (4 candidates, 3 words) run in one round, interleaved (word by word, candidate by candidate). Round 0 is a smoke round: its output is kept in `evidence/run/smoke.txt` and its time is not counted. Then 40 measured rounds. The brief asks for at least 30.
- Statistics: median, and p95 by nearest rank (`ceil(0.95 * n)`, so the 38th of 40 values). Min and max are kept.
- Judging: the ranking of the candidates, and the gap between them, matter more than the absolute numbers, because the host was loaded.
- Time box: 1 h.

**Deviations.** None from the protocol. During set-up the first trial of `floor-bun-empty` used `bun -e ''`, which prints the Bun help instead of running. It was changed to `bun -e 0` before the measured run. The trial output was discarded.

**Commands (from the repository root):**

```bash
cd tab-recap && bun install --frozen-lockfile && cd ..
bun docs/research/studies/2026-12-11-cli-startup/scripts/measure.ts --runs 40
```

The script builds `tab-recap/dist/tab-recap` with `bin/build.ts` when the binary is missing or not fresh (`dist/` is git-ignored). The `build:` line of `summary.md` says which case happened: present and fresh, built, or build step run. It writes `raw.tsv`, `smoke.txt`, `sandbox-files.txt` and `summary.md` to `evidence/run/`. Use `--out <folder>` to write elsewhere, and `--root <tab-recap folder>` to measure another tree.

**Host (measured, from `evidence/run/summary.md`, 2026-12-12 02:37 UTC):** Linux 6.12.121+deb13-cloud-amd64, 16 CPUs (Intel Xeon W-2175 at 2.50 GHz), Bun 1.4.4. Load average 53.10 39.42 23.22 before the run and 52.34 43.38 26.84 after it. Other agents and gates ran on the machine at the same time.

**Not done.** No daemon was started or stopped. No installed `tab-recap` was run. No idle host was available, so no idle numbers exist (UNMEASURED).

## Findings

All times are milliseconds to exit, 40 measured rounds per row. Source: `evidence/run/summary.md`, raw values in `evidence/run/raw.tsv`.

| candidate | word | median | p95 | min | max |
| --- | --- | ---: | ---: | ---: | ---: |
| floor-bun-empty | usage-error | 48.8 | 66.1 | 37.7 | 105.6 |
| floor-bun-empty | status | 47.4 | 67.0 | 36.5 | 70.4 |
| floor-bun-empty | refresh | 48.8 | 57.5 | 37.1 | 62.3 |
| compiled-via-run | usage-error | 272.1 | 333.1 | 201.1 | 402.4 |
| compiled-via-run | status | 267.6 | 329.0 | 216.4 | 450.3 |
| compiled-via-run | refresh | 273.3 | 331.8 | 219.1 | 349.4 |
| compiled-direct | usage-error | 170.1 | 211.3 | 140.8 | 234.7 |
| compiled-direct | status | 180.6 | 228.7 | 128.0 | 292.1 |
| compiled-direct | refresh | 184.1 | 321.2 | 140.4 | 345.8 |
| source-via-run | usage-error | 586.2 | 785.2 | 452.8 | 968.4 |
| source-via-run | status | 572.7 | 674.0 | 455.5 | 888.1 |
| source-via-run | refresh | 586.9 | 795.4 | 448.3 | 921.8 |

1. **Design D8's 190 ms cannot be tied to one candidate.** D8 says "about 190 ms for the whole tree today" and names no candidate. Under this load, the 190 ms is close to the median of `compiled-direct` (170 to 184 milliseconds). It is far from the median of `compiled-via-run` (268 to 273 milliseconds, p95 329 to 333 milliseconds). The match with `compiled-direct` is inferred, and it holds only under this load. On an idle host `compiled-via-run` could also be near 190 ms, and no idle measurement exists (UNMEASURED). Confidence: low.
2. **The source path is about twice as slow as the compiled path through `run.ts`.** Medians are 573 to 587 ms, against 268 to 273 ms (derived: about 2.1 times). Confidence: medium.
3. **The word does not change the time.** Within one candidate the three words differ by 4 to 14 ms in the median, which is inside the run-to-run spread (derived from the table). The cost is load of code, not the work of the command. Confidence: medium.
4. **Where the time goes (derived, from medians of `usage-error`).** Bun alone takes about 49 ms. The `run.ts` launcher and the child spawn add about 100 ms on top of the binary (272 minus 170). The binary takes about 170 ms. Source load adds about 540 ms on top of Bun (586 minus 49). Confidence: low to medium, because each part is a difference of two loaded measurements.
5. **No daemon, no config, no real state was touched.** `evidence/run/sandbox-files.txt` lists only the Bun runtime cache (284 files) in the sandbox. The sandbox holds no daemon pidfile or lock. The smoke output shows `daemon   not running` for `status` and exit 1 for `refresh` because the store did not exist. Confidence: high.

## After the thin client (API-6v)

**What ran.** The same script, unchanged, on the same machine, on 2026-12-12, at tab-recap 3.21.0 and commit `1b2e2287` (branch `track/API-6v-thin-checks`, which holds every package of MR 6). Command: `bun docs/research/studies/2026-12-11-cli-startup/scripts/measure.ts --runs 40 --out <folder>`. No daemon ran in the sandbox, so no word reached the API. See Limits.

**The host changed between the baseline and this run.** The baseline ran at load average 53. An empty Bun call took 48 ms. This run ran at load average 9 to 12. An empty Bun call took 204 ms. Other jobs on the machine (Python processes) slowed every process start. Do not compare the absolute numbers of the two runs. Slow process start is the cause (derived from the floor row).

**Paired run (the fair comparison).** To remove the host change, the script ran twice in a row under the same host state. The first run used the baseline tree (`git archive 4d02fc87`, unpacked in a scratch folder, `bun install --frozen-lockfile`). The second run used the current tree. Both runs show the same floor (205 to 217 ms). Source: `evidence/paired-before/summary.md` and `evidence/paired-after/summary.md`. Median in ms, 40 rounds each.

| candidate | word | before (4d02fc87) | after (1b2e2287) | change |
| --- | --- | ---: | ---: | ---: |
| floor-bun-empty | usage-error | 209.5 | 209.9 | 0% |
| compiled-via-run | usage-error | 520.3 | 524.8 | +1% |
| compiled-via-run | status | 537.4 | 517.7 | -4% |
| compiled-via-run | refresh | 533.1 | 492.0 | -8% |
| compiled-direct | usage-error | 290.8 | 289.7 | 0% |
| compiled-direct | status | 290.5 | 300.9 | +4% |
| compiled-direct | refresh | 299.5 | 255.5 | -15% |
| source-via-run | usage-error | 617.2 | 616.8 | 0% |
| source-via-run | status | 624.0 | 611.3 | -2% |
| source-via-run | refresh | 595.5 | 325.7 | -45% |

The change column is derived from the two medians. A change of 5% or less is inside the run-to-run spread (the p95 is 10% to 15% above the median).

**First rerun (not paired).** `evidence/after/summary.md` holds an earlier rerun at the same commit. It agrees with `paired-after` within 5% for every row. The baseline run is in `evidence/run/`. The baseline numbers in the Findings table above stay as the record of the first run.

**Findings after the change.**

1. **A word that now ends in the CLI entry gets faster. Words that still run the old tree do not.** `refresh` without a daemon prints "the daemon is not running" and exits. It no longer loads the old command tree. On the source path it fell from 596 to 326 ms (-45%). The compiled binary gains much less: -15% direct and -8% through `run.ts`. Confidence: medium. Both ends of each pair ran under one host state.
2. **`usage-error` and `status` did not move.** An unknown word goes to the old path by design. `status` with no daemon also runs the old path, after a failed look for the daemon. Neither word reaches the API in this study. Confidence: medium.
3. **The compiled binary keeps most of its load cost.** The binary holds the whole tree in one file. A word that skips the old tree saves only 40 to 80 ms of about 500. The thin entry cuts the load only on the source path. Confidence: low to medium. This is inferred from three rows and one host state.
4. **The `status` module reached the database code, and the fix did not change the number.** The module graph of the six terminal and four desktop lifecycle words reached `src/adapters/db/` through one import in `bin/commands/status.ts` (`pointsIn`). Commit `aa2b44fd` moved the listing to `src/adapters/os/rollback-points.ts`, which has no database import. The import test now passes. A second paired run on the fixed tree (`evidence/fixed-before`, `evidence/fixed-after`, floor 199 to 211 ms) shows `status` at 523 ms before and 547 ms after through `run.ts`. The binary alone took 293 and 299 ms. The source path took 593 and 621 ms. These changes are inside the spread. With no daemon, `status` runs the old path, so the import fix cannot help it. The gain shows only when `status` reaches a running daemon, which this study did not measure. Confidence: medium.
5. **No number for a call that reaches a running daemon.** The study may not start a daemon. The cost of a served API call is UNMEASURED.

**Against design D8.** D8 sets a target of tens of milliseconds and cites 190 ms. No row reaches either one on this host. The floor of an empty Bun call was 205 ms in the paired run, so the target cannot be tested on this host state. Compare future runs by the floor row.

## Options rejected and drawbacks

- **hyperfine:** not installed on this machine (checked with `which hyperfine`). A Bun script also lets API-6v rerun it with no new tool.
- **Idle-host measurement:** not possible during the run. The host stays loaded, so the numbers are an upper bound.
- **`refresh` with a ready store:** needs a store that the daemon created. The study does not start a daemon, so a store-ready `refresh` is out of scope.
- **Measuring through `bin/tab-recap.mjs` directly:** it is the same code as `source-via-run` minus `run.ts` (about one extra module). It was left out to keep the table small.

## Limits and threats to validity

- **Load (internal).** Load average 53 on 16 CPUs inflates every time and widens p95. The floor of 48 ms for an empty Bun call is itself a sign of this. Compare the ranking and the gaps, not the absolute numbers, and rerun on a quiet host when one is free.
- **Warm cache (internal).** Round 0 warms the page cache and the Bun runtime cache in the sandbox. A first call after a reboot, or a call with a cold `HOME`, is slower. It is not measured.
- **Sandbox, not the real home (construct).** The sandbox holds no herdr config and no state store. A real home with a daemon and a store changes what `status` reads and what `refresh` does.
- **Three words (external).** The result holds for words that need no daemon. Words that talk to the daemon, and words that load more code (`hooks`, `pane`, `eval`), can take longer.
- **Version (reproducibility).** The result holds for tab-recap 3.21.0 at commit `4d02fc87`, Bun 1.4.4 and the host above. The script ran clean from a fresh worktree on 2026-12-11 (`bun install --frozen-lockfile`, then `bin/build.ts` built the binary, then the command above). The binary was present and fresh before the measured run, so `evidence/run/summary.md` says `build: binary present`. The script did not build it in that run. The script builds the binary only when it is missing or not fresh.
- **Spawn cost in the timer.** `Bun.spawnSync` adds a small fixed cost to each row. It is the same in each row, so it cancels in the differences.

## Recommendation

Proceed. Use these numbers as the "before" baseline for the thin client.

- State the baseline for an API command as 268 to 273 ms median through `bin/run.ts` on this host under load. The binary alone takes about 170 to 184 ms. The text of design D8 ("about 190 ms for the whole tree") names no candidate. Its match with the binary alone is inferred and holds only under this load. When MR 5 and MR 6 report their gain, they must compare the same candidate, `compiled-via-run`, and also report `compiled-direct`.
- A thin client inside the compiled binary cannot go below the Bun launcher cost of `run.ts` (about 100 ms here). The plugin command must stop going through `bun bin/run.ts` to remove that cost. Design D8 does not say whether it should. API-6v should report the `compiled-via-run` figure and the `compiled-direct` figure side by side. The owner can then see which part the thin client moves.
- Confidence: medium. The ranking is stable. The absolute numbers are an upper bound.

## Open questions and follow-ups

- **API-6v (done).** The after numbers are in the section above, with the fixed-tree rerun. The status is `concluded`.
- **A call that reaches a running daemon.** Measure `status` and `refresh` against a daemon in a new study. This study may not start one.
- A new API word may join the `WORDS` list in `scripts/measure.ts`. The old words must keep their names, so the before and after rows match.
- What is the cost on an idle host? A rerun on a quiet machine would settle it.
- Does `bun bin/run.ts` need to stay in `herdr-plugin.toml` for the thin client? This is a design question for the owner, not for this study.
