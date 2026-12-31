# Run the daemon-api work packages

This folder holds the tools that build the packages of `../packages.json`, one wave at a time.

| File | What it does |
| --- | --- |
| `wave-args.ts` | Checks that a wave can start. Prints the Workflow args when it can. |
| `api-wave.js` | The Workflow script. It builds one wave. It never pushes. |

## Models for each stage

| Stage | Model | Effort | Does |
| --- | --- | --- | --- |
| Scout | Haiku | low | Checks, read-only, that the package inputs exist on `origin/main` |
| Build | Sonnet | high | Makes the worktree, writes the code and the tests, runs the gates, commits |
| Review | Sonnet | high | Reads the diff against the package. Finds blockers and should-fix items |
| Fix | Sonnet | high | Applies the findings, runs the gates again, commits. Two rounds at most |
| Judge | Opus | high | An adversarial check before the merge, only where `needsOpusJudge` is true. One fix round if it holds |

At most `maxBuilders` (3) build and fix agents run at the same time. The gates of all worktrees run one at a time behind
`TEST_HOST_LOCK`.

## Before the first wave

1. Make sure that the merge queue is on `main`: `join/agent-recap-tools`, `join/change-feed` and MR !616.
2. Merge the docs merge request of `openspec/changes/daemon-api` (branch `track/SW-daemon-api-design`).
3. Decide on the branch prefix. `track/API-` has no scope check in `ci/check-track.ts`. To add one, open an FND merge
   request first.

## Run one wave

1. From the root of a worktree that is not the main checkout, run:

   ```sh
   bun openspec/changes/daemon-api/run/wave-args.ts <wave>
   ```

   The args JSON goes to stdout. The wave numbers are the indexes of `order` in `packages.json`. Wave 0 is the first
   bootstrap.
2. If the command exits with 1, read the reasons on stderr. Do not start the wave. Fix the cause first.
3. Start the Workflow with `scriptPath` set to `openspec/changes/daemon-api/run/api-wave.js` and `args` set to the JSON
   from step 1, as a JSON object.
4. Read the result. Each package has a `status`:
   - `ready-for-mr`: the gates pass, the review approves and the judge (if any) lands it.
   - `needs-attention`: read `openFindings` and `deviations`. Fix by hand, or run the wave again.
   - `blocked-scout`: an input is missing on `main`. A package of an earlier wave is probably not merged.
   - `blocked-build`: read the builder's `blockers`.
5. For each `ready-for-mr` package, push its branch and open its merge request. Use the package's `changelogLabel`.
6. Merge the merge requests. Merge a package with `landsAfter` only after those packages merge. Then rebase it on
   `main` and run its gates again.
7. Go to the next wave only when every package of this wave is merged.

## Run a wave again

Run the Workflow again with the same `args`. A builder finds its worktree and continues on its branch. To continue a run
that stopped, pass `resumeFromRunId` with the same `scriptPath` and `args`.

## The release waves

Wave 7 (API-8) and wave 8 (API-9) each wait for one tab-recap release. After the release ships, run:

```sh
bun openspec/changes/daemon-api/run/wave-args.ts 7 --release R1
bun openspec/changes/daemon-api/run/wave-args.ts 8 --release R2
```

## Clean up

When a package is merged, remove its worktree: `git worktree remove ../API-<id>`.
