# Tasks: one daemon API for everything tab-recap does

Paths are under `tab-recap/` unless they start with `desktop/` or `openspec/`. Each numbered group from 2 on is its own merge
request (the migration table in `design.md`). The label for each group is in that table. Every group that touches code ends
when the plugin gates pass (`bash gates/run.sh lint` and `bash gates/run.sh test`, from `tab-recap/`). No test starts a real
daemon or a real CLI process. Router and client tests run in the test process, on fakes. They use a temporary unix socket and
loopback TCP.

## 1. The design

- [x] 1.1 This change: `proposal.md`, `design.md`, `tasks.md` and `specs/tab-recap/daemon-api/spec.md`. Verify:
      `openspec validate daemon-api --strict` passes.
- [ ] 1.2 The owner answers the decisions O1–O12 and the open questions Q1–Q7 in `design.md`. Then the author updates the
      design to match. This happens before group 2 starts.

## 2. The API moves up to the daemon (MR 1)

- [ ] 2.1 Move the Desktop API, its bus and its discovery file from `src/adapters/desktop/` to `src/adapters/api/`. Start
      them in `src/daemon/run-daemon.ts` with the daemon, and inject the bus into `serveDesktopWith`
      (`src/adapters/desktop/frontend.ts:125-132`, the API starts at line 130). One bus and one `epoch` for the daemon's life.
- [ ] 2.2 The guard tests `Host` before the token (`src/adapters/desktop/api/server.ts:104,108`).
- [ ] 2.3 Verify: the existing `desktop-api-*` tests pass unchanged. New tests: the API answers with the desktop host off.
      A desktop reconnect keeps the port, the token and the `epoch`.
- [ ] 2.4 Gates pass.

## 3. The daemon commands (MR 2)

- [ ] 3.1 Add the nouns **Daemon API**, **API socket**, **Daemon command** and **Local command** to `CONTEXT.md`. The
      **Desktop API** row says it is the TCP listener. Verify: the vocabulary step of `gates/run.sh lint` passes.
- [ ] 3.2 `src/ports/daemon-commands.ts` holds the interface with sum-typed results. `src/daemon/commands/` holds one file
      per command. The commands are `refresh`, `toggleColumn`, `compact`, `curate`, `handoff`, `answerNeed`, `replyToNeed`, `saveSettings`,
      `changeHost`, `restart`. Verify: `test/daemon-commands.test.ts` calls each on fakes.
- [ ] 3.3 Six callers call the commands. They are the Desktop API's refresh and compact, the view pane intents, autocompact,
      the pane-token compaction exchange and the expanded view's curation. None of them adds a request row. Refresh goes to
      the tab's owner. Verify: a test per caller shows it reaches the command with no timer tick. The request poll still
      takes rows from outside clients.
- [ ] 3.4 The curate fix (design D9). `curate` runs one curation per scope and joins the others. `Engine.curate` in
      `packages/session-ledger` gains the option to force the held run or to curate on the facts it has. Verify: a golden
      test replays the 3.14.1 case (a hidden lane with a deferred run) and fails before the fix. After the fix the story is
      written.
- [ ] 3.5 Gates pass, and the session-ledger tests pass.

## 4. The router and the conventions (MR 3)

- [ ] 4.1 `src/wire/api/`: the route table, the types, the body parsers, the error cases and the client over `fetch` with
      `unix`, all as `api/main.tsp` gives them. They import only `src/wire/` and Node.
- [ ] 4.2 `src/adapters/api/`: the two listeners, the middleware chain of design D5, the router and the `/v1` aliases with
      their old shapes and `Authorization: Bearer`. Bodies are read, at most 64 KiB.
- [ ] 4.3 `api.sock` in a `0700` folder with mode `0600`. The socket path limit comes in from `src/host`. Past it, the router
      serves TCP only and `api.json` has no `socket`. The same limit applies to `view.sock` and `hooks.sock`.
- [ ] 4.3a Each listener sets its idle timeout above the longest wait it allows (28 s plus a margin). Verify: a router test
      holds `GET /api/v1/events/?wait=28` open on both listeners until the wait runs out.
- [ ] 4.4 The 12 routes of today answer on `/api/v1/`. `GET /api/v1/health/` answers `plugin` and `features`. The old
      `/v1/health` keeps `ok`. The **Desktop API** row of `CONTEXT.md` says so.
- [ ] 4.5 Verify: one table-driven test runs every route on both listeners. It also covers the error shape, `X-Request-Id`
      and the trailing-slash rule. A contract test reads `api/openapi.yaml` and finds every path, method and error word in
      the route table. A replay of the mod's current calls passes on the `/v1` aliases.
- [ ] 4.6 Gates pass.

## 5. Settings (MR 4)

- [ ] 5.1 `GET` and `PUT /v1/settings` (on `main`) move to `GET` and `PATCH /api/v1/settings/`, and
      `POST /api/v1/settings/_/open-editor/` is added. `saveSettings` writes through the config adapter and calls `refresh`
      for the rewrites, with no second store connection.
- [ ] 5.2 The document lists every setting that the daemon reads, with `appliesOn`, as well as the setup modal's keys. A save
      answers `saved` as setting ids, `rejected` with `invalid`, and `isRestartNeeded`.
- [ ] 5.3 Verify: the settings e2e test runs on both listeners and asserts that nothing opens a store. A locked, unknown or
      invalid setting comes back in `rejected`. A save of `TAB_RECAP_AGENT_TOOLS` answers `isRestartNeeded: true`.
- [ ] 5.4 Gates pass.

## 6. The new routes (MR 5)

- [ ] 6.1 First, `rules/recap-prompt-boundary.yml` and `recap-never-types` match herdr-core's `terminal.send` and
      `terminal.keys`. The red-line rows of `CLAUDE.md` name the need reply (design D13). Verify: a bad probe bites.
- [ ] 6.2 Daemon, hosts and restart. The self-roll successor starts a daemon when either host is on (design D10). A stop
      through the API writes `daemon.stopping` with the daemon's pid through `markStopping`
      (`src/adapters/os/stop-request.ts`) before the daemon exits, so it exits `0` and systemd does not start it again. Verify: a restart with only the desktop host on
      leaves a daemon. An `ensure` during a stop does not start a second daemon.
- [ ] 6.3 The column toggles and `_/open-view/`.
- [ ] 6.4 Compactions (a start answers a list), handoffs with `wait`, both previews with their body forms, and closed lanes.
      The compaction's id goes in the request's `answer` field and the ask ledger (Q5). Both settle `interrupted` on restart.
- [ ] 6.5 The reply takes its text in the body and serves desktop tabs only. `Idempotency-Key` on the reply and on the two
      starts.
- [ ] 6.6 The event topics `settings`, `hosts` and `daemon`.
- [ ] 6.7 Verify: router tests for each route and status code. A repeated key types once. A handoff wait answers on a state
      change and on timeout. A compaction start with the target `all` answers one compaction per lane.
- [ ] 6.8 Gates pass.

## 7. The thin clients (MR 6)

- [ ] 7.1 A research study that measures the start-up of a CLI call before the change (method: the `research` skill).
- [ ] 7.2 `bin/tab-recap.mjs` and the `tab-recap-desktop` entry import a small entry. It maps each command word to an API
      call or a local command. API commands import only `src/wire/api/` and print the answered `text`. A compile-time table
      declares every word API or local.
- [ ] 7.3 The fallback: on `404`, a missing feature or an older `plugin`, the command runs its previous path.
- [ ] 7.4 The setup and compaction popups use the socket. `handoff` posts and waits on its resource. `--print` and
      `--list-closed` read their routes.
- [ ] 7.5 `start`, `stop`, `toggle` and `status` go through hosts and daemon. They run local only when no daemon runs.
      `ensure`, `startup` and `start` wait for `health` (at most 11 s) after a spawn.
- [ ] 7.6 Verify: thin-client tests with fake I/O against the in-process router, and against a router without each feature.
      A dependency test shows that API commands do not import `src/adapters/db/`. The handoff exit codes do not change.
      Repeat the study after the change and put its numbers in the merge request.
- [ ] 7.7 Gates pass.

## 8. The mod (MR 7)

- [ ] 8.1 `desktop/mods/tab-recap/api.js` calls `/api/v1/` with `X-Auth-Token`. With an older daemon (no `features`), it
      keeps the `/v1` paths.
- [ ] 8.2 The mod restarts through `POST /api/v1/daemon/_/restart/`. It runs `exec ensure` only when health fails. Refresh
      falls back to the CLI only when the daemon is down. Settings go through `GET` and `PATCH /api/v1/settings/`.
- [ ] 8.3 Verify: the mod's calls replayed against an old router and a new router.
- [ ] 8.4 Gates pass.

## 9. No more rows (MR 8)

- [ ] 9.1 One release after groups 7 and 8, the daemon stops taking request rows. The `take…` calls go. The 1 s timer stays,
      because it also beats and follows the hosts.
- [ ] 9.2 The `/v1` aliases and the client fallbacks go. A client that meets an older daemon tells the operator that the
      daemon must restart.
- [ ] 9.3 The legacy import drops old `requests` files instead of turning them into rows.
- [ ] 9.4 A rule forbids `bin/` and the popups to import `src/adapters/db/`, except `rollback` and the offline developer
      tools. Its bad probe bites.
- [ ] 9.5 Gates pass.

## 10. The request table goes (MR 9)

- [ ] 10.1 One release after group 9, a numbered migration drops the `request` table. `RequestPort` loses the request
      methods. Verify: the migration test, and a `rollback` to the release before group 9 still reads its store.
- [ ] 10.2 Gates pass.

## 11. Archive

- [ ] 11.1 When every other task box shows `[x]`, run `openspec archive daemon-api` in the same merge request as the last
      task. Verify: `openspec validate --specs --strict` passes.
- [ ] 11.2 Gates pass.
