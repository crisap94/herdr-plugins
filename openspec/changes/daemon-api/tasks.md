# Tasks: one daemon API for everything tab-recap does

Paths are under `tab-recap/` unless they start with `desktop/` or `openspec/`. Each numbered group from 2 on is its own merge
request (the migration table in `design.md`). The label for each group is in that table. Every group that touches code ends
when the plugin gates pass (`bash gates/run.sh lint` and `bash gates/run.sh test`, from `tab-recap/`). No test starts a real
daemon or a real CLI process. Router and client tests run in the test process, on fakes. They use a temporary unix socket and
loopback TCP.

## 1. The design

- [x] 1.1 This change: `proposal.md`, `design.md`, `tasks.md` and `specs/tab-recap/daemon-api/spec.md`. Verify:
      `openspec validate daemon-api --strict` passes.
- [ ] 1.2 The owner answers the decisions O1–O6 and the open questions Q1–Q7 in `design.md`. Then the author updates the
      design to match. This happens before group 2 starts.

## 2. The daemon commands (MR 1)

- [ ] 2.1 Add the nouns **Daemon API**, **API socket**, **Daemon command** and **Local command** to `CONTEXT.md`. The
      **Desktop API** row says it is the TCP listener. Verify: the vocabulary step of `gates/run.sh lint` passes.
- [ ] 2.2 `src/daemon/commands.ts`: `refresh`, `setColumn`, `compact`, `curate`, `handoff`. Each has a sum-typed result.
      Verify: `test/daemon-commands.test.ts` calls each on fakes.
- [ ] 2.3 These callers call the commands. They are the Desktop API's refresh and compact, the view pane intents,
      autocompact, the pane-token compaction exchange and the expanded view's curate call. None of them inserts a request row. Verify: a test
      per caller shows it reaches the command with no timer tick. The request poll still takes rows from outside clients.
- [ ] 2.4 Curations get their own queue and never wait on a deferred run. A remaining wait is the stage `waiting-for-run`
      (design D9). Verify: a test with a hidden lane whose run pacing deferred shows the story written without that run.
- [ ] 2.5 Gates pass.

## 3. The API socket and the shared route table (MR 2)

- [ ] 3.1 `src/wire/api/`: the route table, request and response types, the error codes, and the client over `fetch` with
      `unix`, all as `api/main.tsp` gives them. The middleware chain of design D5 wraps every route. The Desktop API's `/api/v1/`
      paths stay as aliases with their old shapes and `Authorization: Bearer`. The router in
      `src/adapters/desktop/api/routes.ts` reads its routes from it.
- [ ] 3.2 The router serves on `<state>/api/api.sock` (0600 in a 0700 folder, claimed like `view.sock`) and on TCP. The
      socket path limit per OS comes from the `Host` port. Past that limit, the router serves TCP only. `api.json` gains
      `socket`.
- [ ] 3.3 `GET /api/v1/health/` answers `plugin` and `features` and keeps `version`. The old `/api/v1/health/` keeps its shape. The **Desktop API** row of `CONTEXT.md` says
      so. Verify: the mod's health parse in `desktop/mods/tab-recap/api.js` still accepts it (its test).
- [ ] 3.4 Verify: one table-driven router test runs every route on both listeners. It also covers the list envelope, the
      error shape, `X-Request-Id` and the trailing-slash rule. A socket call needs no token. A TCP call
      without it gets `401`.
- [ ] 3.5 Gates pass.

## 4. Settings in the daemon (MR 3)

- [ ] 4.1 `track/SW-settings-api` merged. `saveSettings` is a daemon command. It writes through the config adapter and calls
      `refresh` for the rewrites, with no second store connection. Verify: the settings e2e test passes and asserts that
      nothing opens a store.
- [ ] 4.2 Gates pass.

## 5. The added routes (MR 4)

- [ ] 5.1 Hosts, daemon and restart: `GET /api/v1/hosts/`, `PATCH /api/v1/hosts/{host}/`, `GET /api/v1/daemon/`, `POST /api/v1/daemon/_/restart/`
      (the successor of the self-roll). Its `ensure` now starts the daemon when either host is on. `stop` through the API
      writes `daemon.stopping` before the daemon exits. Verify: a restart with only the desktop host on leaves a daemon. An
      `ensure` during a stop does not respawn.
- [ ] 5.2 Columns, modal and setup: `POST /api/v1/tabs/{tab}/_/hide-column/`, `POST /api/v1/tabs/{tab}/_/show-column/`, `POST /api/v1/tabs/{tab}/_/toggle-column/`, `POST /api/v1/tabs/_/hide-column/`, `POST /api/v1/tabs/_/show-column/`,
      `POST /api/v1/tabs/_/toggle-column/`, `POST /api/v1/tabs/{tab}/_/open-modal/`, `POST /api/v1/tabs/_/open-setup/`.
- [ ] 5.3 Compactions and handoffs as resources: `POST /api/v1/compactions/`, `GET /api/v1/compactions/{id}/[?wait=]`,
      `POST /api/v1/handoffs/`, `GET /api/v1/handoffs/{id}/[?wait=]`, `GET /api/v1/tabs/{tab}/closed-lanes/`, the handoff preview with `note` and
      the closed source. The read-only lists of lanes and needs. Both resources settle `interrupted` on restart through the ask ledger (Q5 settled here).
- [ ] 5.4 Body forms for `reply` and `compact`, with the old query forms kept on the `/api/v1/` aliases. `Idempotency-Key` on the three starting
      `POST`s. The `recap-prompt-boundary` and `recap-never-types` rows of `CLAUDE.md` name the need reply (design D13).
- [ ] 5.5 `GET /api/v1/autocompact-decisions/` (unless Q7 keeps it local).
- [ ] 5.6 Verify: router tests for each route and status code in `design.md` D11. A repeated key types once. The mod's
      current calls, replayed against the router, pass.
- [ ] 5.7 Gates pass.

## 6. The thin `tab-recap` (MR 5)

- [ ] 6.1 A research study that measures the start-up of a CLI call before the change (method: the `research` skill).
- [ ] 6.2 `bin/tab-recap.mjs` imports a small entry. The entry maps the command word to an API call or a local command. API
      commands import only `src/wire/api/` and print the answered `text`. A compile-time table declares every word API or
      local.
- [ ] 6.3 The fallback: on `404`, a missing feature or an older `plugin`, the command runs its previous path.
- [ ] 6.4 Verify: thin-client tests with fake I/O against the in-process router, and against a router without each feature.
      A dependency test shows that API commands do not import `src/adapters/db/`. Repeat the study after the change. Put its
      numbers in the merge request.
- [ ] 6.5 Gates pass.

## 7. The thin `tab-recap-desktop` and the mod (MR 6)

- [ ] 7.1 `tab-recap-desktop` refresh, doc, settings and status through the API, with the same fallback.
- [ ] 7.2 The mod restarts through `POST /api/v1/daemon/_/restart/`. It runs `exec ensure` only when health fails. Refresh falls
      back to the CLI only when the daemon is down. `reply` sends its text in both the body and the query for one release.
      Verify: the mod's tests with a fake API, including an older API that reads only the query.
- [ ] 7.3 Gates pass, and the mod's tests pass.

## 8. The popups (MR 7)

- [ ] 8.1 The setup popup reads and saves through `/api/v1/settings/` on the socket. The compaction popup posts the compaction.
      Neither opens the store. Verify: their tests against the in-process router.
- [ ] 8.2 Gates pass.

## 9. Handoffs and events (MR 8)

- [ ] 9.1 `tab-recap handoff` posts to the resource and waits on it. `--print` and `--list-closed` read their routes. The
      exit codes do not change. Verify: the handoff command tests run against the router.
- [ ] 9.2 Event topics `compaction`, `handoff`, `settings`, `hosts`, `daemon` and the `topic` filters. Verify: a stage change
      wakes a filtered long-poll. A new epoch tells the client to reload.
- [ ] 9.3 Gates pass.

## 10. The lifecycle commands (MR 9)

- [ ] 10.1 `start`, `stop`, `toggle` and `status` go through the API. They run local only when no daemon runs. `ensure`,
      `startup` and `start` wait for `health` (at most 11 s) after a spawn. Verify: tests with a fake spawner and a router
      that comes up late.
- [ ] 10.2 Gates pass.

## 11. The request table goes (MR 10)

- [ ] 11.1 One release after group 10, make these changes. The daemon stops polling requests. The `take…` methods go. The
      legacy import drops old `requests` files instead of turning them into rows. A numbered migration drops the `request`
      table.
- [ ] 11.2 A rule forbids `bin/` and the popups to import `src/adapters/db/`, except `rollback` and the offline developer
      tools. Its bad probe bites.
- [ ] 11.3 Remove the fallbacks of groups 6 and 7. A client that meets an older daemon tells the operator that the daemon must restart.
- [ ] 11.4 Gates pass.

## 12. Archive

- [ ] 12.1 When every other task box shows `[x]`, run `openspec archive daemon-api` in the same merge request as the last
      task. Verify: `openspec validate --specs --strict` passes.
- [ ] 12.2 Gates pass.
