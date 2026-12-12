# Design: one daemon API for everything tab-recap does

## Context

Paths are under `tab-recap/` unless they say otherwise. Every row was checked in the code on `main` at 25f7cb81. The settings rows were checked again at 481e7774 (release
3.16.3). Every row was checked again at 7b9f4d8b (release 3.20.3). The agent tools and the change feed are on `main` since
3.17.0 and 3.18.0. Lanes on other machines came in 3.20.0, and the daemon runs as a systemd user service since 3.20.2.

| Fact | Where |
| --- | --- |
| Two CLIs. `tab-recap`: show, compact, handoff, configure, start, startup, ensure, stop, toggle, status, column, columns, refresh, backend, rollback, plus `eval`, `autocompact`, the slotted `hooks` and `pane`, and `mcp install|uninstall`. `tab-recap-desktop`: ensure, start, stop, status, refresh, doc, `settings [set k=v…]` | `bin/run-command.ts`, `bin/command-table.ts`, `bin/run-desktop.ts` |
| A CLI call loads the whole tree before it decides anything (the launcher imports `bin/tab-recap.ts`, which imports every command) | `bin/tab-recap.mjs`, `bin/run-command.ts` imports |
| Five request kinds go through the `request` table: refresh, visibility, compact, curate, handoff. The daemon takes them on a 1 s timer | `src/adapters/db/requests.ts`, `src/daemon/run-daemon.ts` `poll`, `src/daemon/timing.ts` (`REQUEST_POLL_MS = 1000`) |
| Writers of request rows outside the daemon: the CLI (refresh, column, columns, compact, handoff), `tab-recap-desktop refresh`, the settings popup (rewrites after a language change), the compaction popup. The one-time legacy import also turns old `requests` files into rows | `bin/run-command.ts`, `bin/cli-actions.ts`, `bin/compact.ts`, `src/recap/application/handoff-request.ts`, `bin/run-desktop.ts`, `src/setup/run-setup.ts`, `src/compact/run-compact.ts`, `src/adapters/db/import/import-rows.ts` |
| Writers of request rows **inside** the daemon. The same daemon then polls these rows back. The writers are: the Desktop API's refresh and compact, the view pane's compact intent, autocompact, the pane-token compaction exchange, the expanded view's curate | `src/adapters/desktop/api/routes.ts`, `src/adapters/desktop/engine.ts`, `src/daemon/slots/view.ts`, `src/daemon/autocompact.ts`, `src/recap/application/compact-requests.ts`, `src/recap/application/expanded-view.ts` |
| `config.env` is written by `backend`, `settings set`, the settings popup, and by the daemon's `PUT /v1/settings` (on `main` since 3.15.0), which also opens a second store connection to queue the rewrites | `bin/run-command.ts`, `bin/desktop-settings.ts`, `src/setup/run-setup.ts`, `src/daemon/desktop-settings.ts` |
| Settings as the daemon answers them: `{locale: {setting, effective}, settings: [...]}`. Each item is `{id, env, kind, value, options, locked, labels?, other?}`, and `kind` is `choice`, `multi`, `number` or `text`. A save adds `saved` (as `config.env` names) and `rejected`, whose `why` is `unknown`, `locked` or `invalid` (a value outside the choices, or a text or number that does not parse). The list holds only the setup modal's keys. So a save refuses `TAB_RECAP_AGENT_TOOLS`, `TAB_RECAP_REVIEW_*`, `TAB_RECAP_HOOKS_FEED` and `TAB_RECAP_REMOTE_GUI_DIR` as `unknown`. The agent tools' MCP wiring reads `TAB_RECAP_AGENT_TOOLS` only at the daemon's start. The hooks read it again at each hook, for the feed and the restore ids | `src/daemon/desktop-settings.ts`, `src/daemon/desktop-settings-model.ts`, `src/recap/application/setting-options.ts`, `config.example.env` |
| The handoff CLI queues a row, then polls the `handoff_answer` table every 500 ms for up to `HANDOFF_WAIT_MS` | `src/recap/application/handoff-request.ts`, `handoff-limits.ts` |
| Direct reads by clients. Daemon files: `daemon.lock`, `daemon.pid`, `daemon.beat`, `daemon.starting`, `daemon.stopping` (`stop` writes it before its SIGTERM, so an `ensure` does not respawn a daemon that is shutting down). Other files: `disabled` (both hosts), `hosts.json`, `hosts.live.json`, `merge-blocked`, rollback points, the published `index.json` and `<tab>.json`, `api.json` | `bin/commands/status.ts`, `bin/ensure-daemon.ts`, `bin/desktop-daemon.ts`, `bin/desktop-document.ts`, `desktop/mods/tab-recap/` |
| The **Desktop API**: `node:http` on `127.0.0.1`, ephemeral port, 32-byte bearer token, `Host` check, 64 KiB body cap, discovery in `api.json` (0600). Errors are `{error, detail?}` | `src/adapters/desktop/api/server.ts`, `discovery.ts`, `reply.ts`, `src/adapters/desktop/constants.ts` |
| Its events: an in-memory ring of 500 `{seq, topic, tab, at}`, topics `index`, `tab`, `notice` (no producer for `notice`). Long-poll `GET /v1/events?since=&wait=` (default 25 s, cap 28 s). A lost seq or a new daemon answers `reset` | `src/adapters/desktop/bus.ts`, `api/events.ts` |
| The view server: newline-delimited JSON on `<state>/view/view.sock`. A pane sends `hello`, `resize`, `key`, `tap`, `intent` (refresh, hide, show-modal, compact, configure), `ping`. The daemon pushes `frame`s | `src/daemon/view/server.ts`, `intents.ts`, `src/wire/view/protocol.ts` |
| The hooks endpoint: HTTP over `<state>/hooks/hooks.sock`, served by `@stateforge-labs/harness-hooks`. The plugin's own route is `POST /pre-compact/claude`. Stop and SessionStart go through the package's routes. Shims are `curl --unix-socket`, 5 s, fail-open. **There is no `/hook/claude` route** (the brief's name was wrong). Claude's `UserPromptSubmit` is a hook event too, and its answer carries the change feed (`TAB_RECAP_HOOKS_FEED`: at most 1 500 bytes, or up to the 9 000-byte context budget for the facts given back after a `/clear` or a resume) | `src/adapters/hooks/endpoint.ts`, `src/wire/hooks/contract.ts`, `src/adapters/hooks/pre-compact-script.ts` |
| The **agent tools**. `POST /agent/mcp` on `hooks.sock`. A relay that `tab-recap mcp install` registers in Claude's MCP settings sends `{kind: "list", caller}`, `{kind: "call", caller, tool, args}` or `{kind: "rpc", caller, method, params}`, and gets `{kind: "tools"}`, `{kind: "result"}` or `{kind: "rpc"}`. The relay answers `initialize`, `server/discover` and `ping` itself, sends `tools/list` as `list` and `tools/call` as `call`, and forwards every other request as `rpc`. It ignores notifications. That is how Claude Code reads the four skills (`skill://` resources). The caller claim comes from the relay's environment (`HERDR_PANE_ID`, `CLAUDE_CODE_SESSION_ID`), never from a tool argument. The daemon finds the lane by the session id, as the hooks do, and uses the pane only when no session id came. When the agent tools are on, the hooks slot renews the relay file (`<state>/agent-mcp.mjs`) at the daemon's start, if the file exists. `mcp install` creates it. A proposal call holds the request for up to 45 s (`AGENT_LIMITS.verdictWaitMs`) while the review runs | `src/adapters/hooks/agent-route.ts`, `src/wire/agent/contract.ts`, `src/adapters/agent/relay-script.ts`, `src/adapters/agent/callers.ts`, `src/adapters/agent/skills.ts` |
| **Proposals** are rows in the `proposal` table (migration 024), with the verdict `pending`, `accepted`, `rejected` or `asked`. The review job judges each one, except a protected proposal, which is rejected at once. Only an accepted proposal changes the ledger. A failed review removes its pending row. A daemon start with the agent tools on removes every pending row | `src/adapters/db/proposals.ts`, `src/recap/application/proposal-review.ts`, `src/daemon/proposals.ts` |
| A direct `ensure` returns `started` as soon as it spawns the daemon, before the daemon listens. Under the systemd service it waits up to 11 s for a live lock holder, and starts the daemon directly when none comes. Neither path waits for the API. A replace takes up to 45 s. A daemon whose beat is 3 min old is killed | `bin/ensure-daemon.ts` |
| Self-roll is a full restart: a waiter runs `ensure` after the old daemon exits. The token changes, the TCP port is a new ephemeral one (the OS can give the same number), the bus resets, view panes get `bye`. The roll writes `daemon.stopping` with its own pid before its SIGTERM (3.20.3). When no herdr server answers, it reads herdr's `plugins.json` to find the active install (3.20.2) | `src/daemon/slots/roll.ts`, `src/daemon/view/roll.ts`, `src/adapters/herdr/active-install.ts` |
| The starter runs the daemon as a **systemd user service** when `systemd-run --user` works: `Restart=on-failure` after 5 s, `KillMode=process`, at most 5 starts in 120 s. So the daemon survives the end of the tool that started it (`hc exec` too). `TAB_RECAP_SCOPE=off` or no systemd starts it directly, as before. If the service does not start the daemon, the starter starts it directly. Under the service, `ensure` reports the lock holder's pid | `src/adapters/os/scope-spawn.ts`, `bin/ensure-scope.ts`, `bin/ensure-daemon.ts` |
| **Why the daemon stops** decides its exit code. A SIGTERM after a tab-recap command wrote `daemon.stopping` with this daemon's pid exits 0. A SIGTERM that no tab-recap command asked for exits 1, so systemd starts the daemon again. Both hosts off exits 0. The daemon logs the cause | `src/daemon/run-daemon.ts` (`StopCause`, `exitOf`), `src/adapters/os/stop-request.ts` |
| **Lanes on other machines** (3.20.0). A lane whose pane id is `<machine>/<terminal>` runs on another machine. For each shown tab, every 60 s and when herdr-core reports a change, the daemon reads that machine's published `index.json`, and the tab's `<tab>.json` when it changed, through herdr-core (from `TAB_RECAP_REMOTE_GUI_DIR`) and merges them into the local tab document. A lane from another machine has `machine`, the machine's name. A local lane has no `machine` field | `src/recap/application/remote-recaps.ts`, `gui-remote-merge.ts`, `src/adapters/herdr-core/remote-gui.ts`, `src/recap/domain/remote-lane.ts`, `schema/gui-tab.v2.schema.json` |
| One daemon serves both recap hosts. Each host has its own `disabled` switch. The daemon exits when both are off | `src/daemon/state.ts` `followHosts`, `bin/cli-actions.ts` `stop`, `bin/desktop-daemon.ts` |
| The mod: `fetch` to the Desktop API with a health check before every call (pid and `startedAt` must match `api.json`). It runs `exec` for `tab-recap-desktop ensure`, `stop`/`start` (restart), `settings` and `settings set` (only when `/v1/settings` answers `404` or the daemon is down), `refresh` (fallback), and `touch`/`rm` of the `open.<tab>` marker (fallback). A mod has no raw sockets. Nobody ever tested whether its `fetch` can stream a response | `desktop/mods/tab-recap/api.js`, `commands.js`, `settings.js`. Study `docs/research/studies/2026-11-08-desktop-transport-cli-vs-socket` |

Prior art (outside research, summarised). Docker and Podman serve one HTTP API over a unix socket. File mode guards the socket. The
version is in the path, and a ping serves discovery. Tailscale uses a unix socket where it can and loopback TCP with a token where
it cannot. Syncthing's events are a long-poll resumed with `since=<id>`. These are the patterns this design follows.

## Goals and non-goals

**Goals.** One API. The daemon is the only process that runs tab-recap's logic and writes its store. Every client is thin. No
polling delay. One code path per action. A CLI that starts in tens of milliseconds.

**Non-goals.** Remote access. Lanes on other machines need none: a daemon reads the other machine's published files
through herdr-core, so those files stay a machine-to-machine interface, and no daemon calls another daemon's API. A new frame format for the view panes. Changing the hooks contract. Changing what any command
does or says.

## Decisions

### D1. The daemon is the only writer, behind one command layer

Inside the daemon, one module holds the **daemon commands**: `refresh`, `toggleColumn`, `compact`, `curate`, `handoff`,
`answerNeed`, `replyToNeed`, `saveSettings`, `changeHost`, `restart`. Each is a typed function with a sum-typed result.

Every caller calls the same function:

- the API handlers, on both listeners,
- the view server's pane intents,
- the daemon's own timers (autocompact, the pane-token compaction exchange),
- the expanded view (curate).

Nothing inserts a row in the `request` table any more. The table, its five `take…` methods and the 1 s `poll` of requests go
away at the end of the migration (D12, MR 8).

While the daemon runs, it is also the only writer of `config.env`, the `disabled` switches and `hosts.json`. The one exception
is bootstrapping. When no daemon runs, a **local command** may write `config.env` (settings), a `disabled` switch (stop,
start) or `hosts.json` (ensure). No daemon is reading those files at that moment, and the daemon reads them when it starts.

A second exception is temporary. For one release after the thin CLI ships, a new client can meet an older daemon. That client
runs the command's previous path (D10). That path still writes rows, `config.env` and switches. MR 8 ends it.

This keeps the layering. Commands live in `src/daemon/` (the composition root) and call application code and ports. Only
adapters write files.

### D2. Two listeners, one router

| Option | CLI | herdr-app mod | Popups (setup, compact) | View panes | Hooks |
| --- | --- | --- | --- | --- | --- |
| Loopback TCP + bearer + `api.json` (today) | Works, but every call reads a secret file and checks health first | **Works** (the spike passed) | Works, same cost as the CLI | Not needed | Possible, but shims would need the token |
| Unix socket only | **Best**: fixed path, no token, no discovery. Bun's `fetch` takes a `unix` option | **Impossible**: a mod has no raw sockets and `fetch` over a unix socket is undocumented | **Best** | Already unix (`view.sock`) | Already unix (`hooks.sock`) |
| Both, one router | Socket | TCP | Socket | Unchanged | Unchanged |

**Decision: both.** One router serves `<state>/api/api.sock` and the loopback TCP listener.

- **The daemon serves the API from its start.** Today the API exists only while the desktop host runs: `serveDesktopWith`
  starts it when the desktop host connects (`src/adapters/desktop/frontend.ts:125-132`, `src/daemon/hosts.ts:158`). A
  daemon that serves only the terminal has no API, and each desktop connection gets a new port, token and bus. MR 1 moves
  the API, its bus and `api.json` up to the daemon.

- **The socket** is created in a `0700` folder with mode `0600`, like `view.sock`. It needs no token: only the user can
  connect. Its path is fixed, so a client needs no discovery and survives a restart without reading anything.
- **The TCP listener** keeps the token, the `Host` check, the ephemeral port and `api.json`. `api.json` gains a
  `socket` field, so one file describes both. The token moves to the `X-Auth-Token` header (D5). The field is left out when the daemon serves TCP only.
- When the socket path is too long (107 bytes on Linux, as `SOCKET_PATH_MAX` says. macOS allows only 103, see Risks), the
  daemon logs it and serves TCP only. The thin client then falls back to `api.json`.
- `GET /api/v1/health/` stays open on TCP and answers no secret.
- **Held requests.** A listener that holds a request sets its idle timeout above the longest wait it allows. That is the
  28 s cap of events and handoff waits, plus a margin. Bun closes a request that sends nothing after 10 s unless it is told otherwise.
  The agent route on `main` shows the cost. Its 45 s verdict wait has no idle timeout set. So the agent can read "not
  running" while its proposal is still in review, and it asks again. A router test holds a request for the full cap on both
  listeners.
- Today the token is checked before `Host` (`src/adapters/desktop/api/server.ts:104,108`). The new chain checks `Host`
  first, so a web page that guesses the port gets `403001` and learns nothing about the token.

### D3. The view server and the hooks endpoint stay where they are

They keep their sockets and protocols:

- **The view protocol** pushes terminal frames and takes keys. It is a stream of screens, not resources, and it already is a
  thin client.
- **The hooks shims** are installed in the person's Claude and Codex settings with the path of `hooks.sock` in them. Their
  route names belong to the external `harness-hooks` package. Moving them would break installed shims for no gain.
- **The agent tools** answer `POST /agent/mcp` on `hooks.sock`. The relay is installed in Claude's MCP settings
  with that path, as the shims are. It speaks MCP's shape (a tool list, a tool call, a text answer), and its caller is a
  harness session. So it is a harness edge (D15), not an API client, and it stays on `hooks.sock`.

What changes is behind them. A pane's `refresh`, `hide` and `compact` intents call the same daemon commands as the API (D1).
The hooks receiver writes no request rows today, so it keeps calling what it calls. The agent tools call daemon commands too.
No agent call writes the ledger: a close or an add becomes a proposal, and only the review job applies an accepted one. So there are three sockets and one TCP port, but one code path.

### D4. The resources, each judged against a client

The first standardization pass gave every noun a full REST shape: lists with paging and filters, item routes and sub-lists
for lanes and needs. Most of it served no client. So each resource now passes four tests:

1. **A client needs it today.** A named CLI command, popup or mod call.
2. **It has identity or state of its own.** Otherwise it is an action on another resource, or a field.
3. **The daemon owns it.** Only the daemon writes it.
4. **Its noun is in `CONTEXT.md`.** No identifier uses `summary`, `sidebar`, `panel`, `offset` or `worker`. Accepted work is
   named after what it is (a **compaction**, a **handoff**), never a "job", because **Job** already means a model call.

| Resource | Shape | Verdict and reason |
| --- | --- | --- |
| Health | singleton `GET` | **Keep.** The mod pings it. `ensure` waits on it. Clients read `features` from it |
| Daemon | singleton `GET`, `_/restart/` | **Keep.** `status` reads it instead of lock files. The mod's restart button uses the action |
| Hosts | list, item `GET`, `PATCH` | **Keep.** Two real items with a switch each. `start`, `stop`, `toggle`, `status` and `ensure` need them. The switch is a field, so `PATCH`, not `_/start/` and `_/stop/` |
| Tabs | list, item `GET`, `_/refresh/`, `_/open-view/` | **Keep.** The mod reads the index and the documents. Refresh and the expanded view are actions on a tab |
| Open lease | sub-resource `POST`, `DELETE` | **Keep, renamed.** The mod makes and ends a lease, so it is a sub-resource (`/tabs/{tab}/lease/`), not two verbs |
| Columns | `_/toggle-column/` on a tab and on all tabs | **Keep only the toggle.** The CLI only toggles. Hiding is the tab's field `isColumnHidden`. An explicit set becomes `PATCH /api/v1/tabs/{tab}/` when a client needs it |
| Needs | `_/answer/`, `_/reply/` | **Keep the two actions. No list, no item route.** A need is a fact inside the tab document, which the mod already reads |
| Lanes | — | **Cut.** No client lists lanes. The tab document carries them |
| Closed lanes | `GET /tabs/{tab}/closed-lanes/` | **Keep.** `handoff --list-closed` needs it, and the tab document does not carry closed lanes |
| Compactions | collection `POST`, item `GET`, `_/preview/` | **Keep.** The CLI, the popup and the mod start compactions. A start answers a list, because the target setting can reach several lanes (`compaction-targets.ts:23-28`). The item `GET` exists because each compaction has a `url`. No list and no `wait` yet |
| Handoffs | collection `POST`, item `GET` with `wait`, `_/preview/` | **Keep.** `tab-recap handoff` starts one and follows it to its end. `wait` replaces the CLI's 500 ms poll of `handoff_answer` |
| Settings | singleton `GET`, `PATCH`, `_/open-editor/` | **Keep as one singleton, with every setting.** The settings are one document that clients read and change together. `PATCH` with the changed ids replaces the first pass's `_/save/`. The document lists every setting that the daemon reads, not only the setup modal's, so a client can change `TAB_RECAP_AGENT_TOOLS` too. Each item says when a change takes effect (`appliesOn`), and a save says when a restart is needed (`isRestartNeeded`). The setup modal edits settings, so its action lives here, not on tabs |
| Events | `GET` long-poll | **Keep.** The mod's feed. New topics only where a client reacts: `settings`, `hosts`, `daemon` |
| Autocompact decisions | — | **Cut.** `tab-recap autocompact` is a developer report on recorded data. It stays local (Q7) |
| Curations | — | **No route.** Only the daemon starts the curator (D9) |
| Proposals | — | **No route yet.** A proposal passes tests 2 to 4: it has its own verdict, only the daemon writes it, and `CONTEXT.md` names it. It fails test 1: its only client is the agent, which reaches it through `/agent/mcp` (D3). The growth table of D5 gives its first route |

The result is 27 operations. Today's Desktop API has 12 routes. The first pass had 40. Every operation in `api/main.tsp` names its
client under **Used by**.

### D5. Conventions, and how the API grows

The conventions follow the Ubidots REST API v2.0, but only the parts that cost nothing until they are used. The
introduction of `api/main.tsp` gives each rule with an example.

**The rules every endpoint follows now:**

- **Paths.** Everything lives under `/api/v1/`. A collection is a plural noun in kebab-case: `/api/v1/compactions/`. An item
  is `/api/v1/compactions/{id}/`. A sub-resource is `/api/v1/tabs/{tab}/lease/`. A singleton is `/api/v1/settings/`. An
  action that is not a field change is a verb after `_/`: `/api/v1/tabs/{tab}/_/refresh/`. Every path ends with `/`. The
  daemon also takes a path without it.
- **Methods.** `GET` reads and changes nothing. `POST` on a collection starts an item (`202` with it). `PATCH` changes the
  given fields (`200`). `DELETE` ends a thing that a client made (`204`). `POST` on `_/{verb}/` does the action. `PUT` is
  not used.
- **Items.** An item that the API gives out with a `url` answers `GET` at that `url`.
- **Lists.** A list is always an object, `{"results": [...]}`, never a bare array. That one choice lets paging come later
  without a break.
- **Fields.** Field names are camelCase. A boolean starts with `is`. A time is milliseconds since the epoch, in a field that
  ends with `At`. Ids are the plugin's own: tab and pane ids as herdr gives them, UUIDv7 for compactions and handoffs (as
  `HandoffId` already is). Free text goes in the body, never in the query string. (Today `reply` puts the operator's text
  in the URL, where logs can see it.)
- **Errors.** Always `{code, error, message, detail?}`. `code` is the status times 1000 plus a case number, for example
  `404003`. `error` is the same case as a stable word, for example `unknown-pane`. The words are today's `ApiFailure` codes,
  plus `unknown-compaction`, `unknown-handoff`, `unknown-host`, `setup-busy`, `not-a-lane`, `unsupported` (D15),
  `idempotency-key-reused` and `daemon-stopping`. `message` is for people. For `400001 validation`, `detail` maps each bad
  field to its messages. Clients branch on `code` or `error`, never on `message`.
- **Headers.** `X-Auth-Token` carries the token on TCP. `X-Request-Id` comes back on every answer. The daemon makes one when
  the client sends none. `Idempotency-Key` goes on a `POST` that starts work or types into a lane. Every answer has
  `Cache-Control: no-store`.
- **Middleware.** Every request passes one chain, in this order:
  1. request id.
  2. access log (never a body or a token).
  3. listener guard (`Host`, then the token, on TCP only).
  4. path (the trailing `/` and the old-path aliases).
  5. body (JSON, at most 64 KiB, it parses).
  6. idempotency.
  7. handler (the schema check, then one daemon command).
  8. error mapper (each refusal in the error shape, anything else `500001`, logged with the request id).

  The view server and the hooks endpoint keep their own code.
- **Words for people.** A response that a CLI prints carries a `text` field, already in the operator's language. The thin
  client prints it and loads no catalog. It keeps a tiny catalog of its own only for "the daemon is not running" and usage
  lines.

**How the API grows.** Inside `/api/v1/` a change only adds an endpoint, an optional field, an optional query parameter, an
event topic or an error code. `GET /api/v1/health/` answers `{isOk, version: 1, plugin, pid, startedAt, seq, features}`. A
client checks for a route group in `features`, not for a version number.

| When | Then | First likely case |
| --- | --- | --- |
| A client needs a new noun | Add the resource. It must pass the four tests of D4 | A lane's own routes, if the mod gets a lane view (Q6) |
| A client must set a field, not flip it | `PATCH` on the item | `PATCH /api/v1/tabs/{tab}/` with `isColumnHidden` |
| A list can pass 200 items | Add `page` and `page_size`, and `count`, `next`, `previous` next to `results`. A call without `page` keeps answering everything | Compactions, if a client lists them |
| A client must narrow a list | Add a filter as `{field}` or `{field}__{lookup}`. The lookups are `in`, `gte`, `lte`, `contains` and `isnull` | `GET /api/v1/compactions/?tab=` |
| A client must react without asking again | Add an event topic | `compaction`, when the mod shows stages live |
| A client follows accepted work to its end | Add `?wait=` to the item `GET` | `GET /api/v1/compactions/{id}/?wait=` for `tab-recap compact --wait` |
| A client shows the agent's proposals | `GET /api/v1/tabs/{tab}/proposals/` answers `{results}` with `{id, shortId, kind, verdict, reason, round, createdAt, decidedAt, url}`, plus a `proposal` event topic. A lost proposal must have a final verdict first (D6) | The desktop shows the pending and the decided proposals on a tab card |
| A shape must break | `/api/v2/`, served next to `/api/v1/` for at least one release | — |

**Where it differs from Ubidots.** Times stay milliseconds (Ubidots writes `createdAt` as ISO text), because every store
record already uses them. Errors add the `error` word, because today's clients branch on it. The API socket needs no token.
Paging, filters, `fields`, `omit` and `sort_by` wait until a list needs them.

**Old paths.** Today's Desktop API has 12 routes. The twelfth is `GET` and `PUT /v1/settings`, on `main` since 3.15.0. The 12 routes keep their `/v1/...` paths, their old shapes and their
`Authorization: Bearer` token as aliases of the new handlers. They stay until every client uses the new paths. MR 8
removes them.

### D6. Which calls are synchronous, accepted, or streamed

| Kind | Status | Calls |
| --- | --- | --- |
| Synchronous read | `200` | health, daemon, hosts, tabs, tab document, closed lanes, compaction, settings, and the compaction and handoff previews (`POST`, they write nothing) |
| Synchronous write | `200` or `204` | open lease (`200` to hold, `204` to end), column toggles, needs answer, settings change, host change |
| Accepted | `202` with the resource | refresh `{tab, isQueued}`, compactions (a list), handoffs (the handoff), needs reply (the need), open view, open editor, daemon restart |
| Wait on a resource | `200` after up to `wait` seconds | `GET /api/v1/handoffs/{id}/?wait=` answers as soon as the handoff changes, or when `wait` runs out (cap 28 s, like events) |
| Stream | long-poll | `GET /api/v1/events/` |

An accepted resource settles to a terminal state. A compaction moves through the stages the store already records (`briefing`,
`compacting`, `restoring`, then `compacted`, `failed`, `unconfirmed` or `skipped`), after `queued` (or `joined`, when a
compaction for that lane already runs). A handoff moves `queued → taken → answered` with the outcome and reason the
`handoff_answer` table holds today. The existing ask ledger (`ask` table) records both. A restart answers them
`interrupted` the way `restartAnswers` does now. A client then does not wait on an id that the new daemon does not know.

**Accepted work is never removed.** It ends in a terminal state that a client can read, also when the work fails or the
daemon restarts. The agent proposals on `main` break this rule. A failed review, and a daemon start with the agent tools on, remove the pending
row, so the agent cannot tell a lost proposal from one still in review. A proposal route (D5) needs a final `lost` verdict first.

### D7. One event stream

The contract keeps the long-poll that the mod already uses (`GET /v1/events?since=<seq>&wait=<s>`), on the new path:
`GET /api/v1/events/?since=<seq>&wait=<s>` answers `{results: [{seq, topic, tab, at}], seq, epoch, isReset}`.

- **Events say what changed. They don't carry the data.** A client reads the resource again. This keeps events small and
  the ring cheap, and a client that misses events loses nothing but time.
- **Topics.** Today's `index`, `tab` and `notice`, plus `settings` (saved), `hosts` (a switch or state changed) and `daemon`
  (stopping, restarting). The mod reacts to each of the new three. A lane's status, a need closed, a compaction stage and a
  new story already arrive as `tab`, because the tab document is published again.
- **Inside the daemon** the same bus also wakes `GET /api/v1/handoffs/{id}/?wait=`. That needs no public topic.
- **Resume.** A client keeps the last `seq` and `epoch`. A new `epoch` (a new daemon) or `isReset: true` (the ring lost that
  seq) means: reload everything you show, then continue from the answered `seq`.
- **The cursor is a `seq`, not a time.** The answer's `seq` is the last event that it holds, so a client never skips what it
  was not shown. The change feed on `main` shows the risk of a time cursor. It moves to "now" before it answers. So it
  loses the items that it cuts for size, and a run that commits late.
- **One bus per daemon.** Today each desktop connection makes its own bus and its own `epoch`
  (`src/adapters/desktop/frontend.ts:128`). MR 1 makes one bus at the daemon's start.
- **Server-Sent Events** would suit the CLI and `curl -N`. They wait, because no client needs them and the mod cannot use
  them (Q4).

### D8. The thin CLI

`bin/tab-recap.mjs` and `bin/tab-recap-desktop.mjs` keep their host check. Then they import a small entry that looks at
`argv[0]` first:

- **API commands** import only `src/wire/api/`. It holds the route table, the request and response types, and a client of about a hundred
  lines over `fetch` with `unix`. These commands print the `text` they get back. The target is tens of milliseconds, against about 190 ms for the
  whole tree today. MR 5 measures it.
- **Local commands** import their own code lazily, as `hooks` and `pane` already do through `bin/command-table.ts`.

The route table in `src/wire/api/` is the one both the daemon's router and the client import. A type over the command words
(`satisfies Record<CommandWord, ApiCommand | LocalCommand>`) makes a new command fail to compile until it says which one it
is.

### D9. No hidden queues: what the curate bug teaches

The 3.14.1 bug, step by step:

1. The window opened a tab's expanded view.
2. Inside the daemon, the expanded read inserted a `curate` row in the `request` table.
3. The next 1 s tick took the row and called `engine.curate`.
4. `engine.curate` waited for the tab's pending recap run. Pacing deferred that run because the lane was hidden.
5. The story waited as long as the deferral did. No log line, no state, no event showed why.

Two things caused it: a detour through a shared queue, and a wait that nobody could see. The design removes both:

- The expanded read calls the `curate` command directly. There is no row and no tick.
- **A command says in its contract what it waits for, and the wait shows.** A curator run that must wait for a recap run asks
  for a **forced run** (or works on the facts it has). It does not wait on a deferral it cannot see. Any wait that remains is a
  named stage of its resource (`waiting-for-run`), visible in `GET` and in the event stream.
- Each kind of work has its own queue: curations, compactions (one per lane, as **Joined request** says) and handoffs. One
  kind never waits behind another kind's pacing.
- **The root of the wait is in the package.** `engine.curate` flushes the tab's held run before the curator runs
  (`packages/session-ledger/src/facade/create-engine.ts:182-187`). A plain direct call is not enough: the expanded view asks
  for a curation on every read, every 5 s (`expanded-view.ts:150`). So the `curate` command runs one curation per scope at a
  time and joins the others. And `Engine.curate` gains an option that says whether to force the held run or to curate on
  the facts it has. That is a change to the session-ledger contract, in MR 2.

### D10. The lifecycle as a thin client sees it

| What the client finds | How it knows | What it does |
| --- | --- | --- |
| No daemon | connecting to `api.sock` fails (`ENOENT` or `ECONNREFUSED`) and no lock holder is alive | API commands print "not running" and exit 1. `ensure`, `startup`, `start` start one (local). `stop` writes the switch (local). `settings` and `backend` run the local settings module |
| A daemon starting | lock held, socket not answering yet | Retry the connection every 100 ms for up to 11 s (today's `STARTING_WAIT_MS`), then say "starting" |
| A daemon stopping or rolling | `503 daemon-stopping`, or the connection drops | Idempotent calls retry for up to 2 s. Others say "restarting, try again" |
| A daemon that crashed or got a SIGTERM that no tab-recap command asked for | the connection drops, then a new `epoch` about 5 s later | Under the systemd service, systemd starts it again. The client acts as for a self-roll. Without the service, nothing starts it until the next `ensure` |
| An older daemon | `health.plugin` is older than the client's code, or a route answers `404 not-found`, or `features` lacks the group | For one release: fall back to today's path for that command. After that: say `daemon vX — restart`, as the column does, and `ensure` replaces it |
| A newer daemon | `health.plugin` is newer | Proceed: `/api/v1/` only adds |
| A running daemon | `health` answers | Call the route |

**`ensure`, `startup`, `start`, `stop` and `status`:**

- **`ensure` and `startup`** stay local commands, because they must work with no daemon. They ask `GET /api/v1/health/` and
  `GET /api/v1/hosts/` first. If the daemon is current and serves this host on this herdr socket, they are done. Otherwise they run
  today's `ensureDaemon` (spawn, or replace). They then **wait until `health` answers** (up to 11 s), which fixes "started
  before listening". With a running daemon, the caller's herdr socket goes in `PATCH /api/v1/hosts/{host}/`, not in `hosts.json`.
- **`start`** sends `PATCH /api/v1/hosts/{host}/ {"isOn": true}` when a daemon runs. Otherwise it writes the switch and runs `ensure`.
- **`stop`** sends `PATCH /api/v1/hosts/{host}/ {"isOn": false}`. The daemon writes the switch, closes that host's columns, and
  exits only when both hosts are off. Before it exits it writes `daemon.stopping` with its own pid
  (`markStopping` in `src/adapters/os/stop-request.ts`, as the roll already does), so an `ensure` fired by
  `pane.agent_detected` does not respawn it. It then exits with the `no-host` cause and code 0, so systemd does not start it again. The answer says which: `{"daemon": "serving"}` (the other host stays on) or `{"daemon": "stopping"}`. With no
  daemon, `stop` writes the switch locally.
- **`toggle`** reads `GET /api/v1/hosts/` and sends the opposite switch.
- **`status`** prints local facts (Bun, runtime, bound keys, state and config paths, rollback point) and, when the daemon
  answers, `GET /api/v1/daemon/`, `/api/v1/hosts/` and `/api/v1/settings/`. With no daemon it prints what it can and says so. It no longer
  reads lock files or `hosts.live.json`.

**Two hosts, one daemon.** Each request that concerns a host names it: `PATCH /api/v1/hosts/{host}/`, and the tab's owner
(`tab_host`) for tab routes. The daemon routes a tab command to the host that owns the tab, as `router.pushTo` does now.

**Self-roll and restart.** The socket path survives a restart, so the CLI only retries. The mod already rediscovers the port
and token after a failed health check. Its long-poll sees a new `epoch` and reloads. `POST /api/v1/daemon/_/restart/` replaces the
mod's `stop` + `start` exec, using the self-roll's successor mechanism, and answers `202` before the daemon goes.

**Every stop that the API causes is an asked stop.** Since 3.20.2 the daemon can run under `Restart=on-failure`, and an
unasked SIGTERM exits 1 on purpose. So a host switch, a restart and a roll each write `daemon.stopping` with the daemon's
own pid before the daemon goes, and the daemon exits 0. Otherwise systemd starts a second daemon 5 s later, and it races
the successor for the lock. The lock still keeps one daemon, but the loser's log says "replaced" and the operator sees two
starts. A restart through the API adds no other systemd step: the successor's `ensure` starts its own service unit.

The successor needs one fix first. The roll's waiter ends with `tab-recap ensure` (`src/daemon/slots/roll.ts`), and that
command does nothing when the terminal host is switched off. A desktop-only person would be left with no daemon. The waiter
must run an `ensure` that starts the daemon when either host is on. This also fixes the self-roll for desktop-only use.

### D11. Inventory: every entry point and its call

`T` = `tab-recap`, `D` = `tab-recap-desktop`. "Local" means it stays in the client process, with the reason.

#### The CLIs and the plugin manifest

| Entry | Does today | Reaches the daemon today | Becomes | Body → response | Codes |
| --- | --- | --- | --- | --- | --- |
| `T startup` (manifest `[[startup]]`) | start the daemon unless the terminal host is off | spawn via `ensureDaemon` | **Local**: it must work with no daemon. Health first (D10) | — | exit 0/1 |
| `T ensure` (manifest event `pane.agent_detected`) | same, quiet | spawn | **Local**, as `startup` | — | exit 0/1 |
| `T start` (action) | switch the terminal host on, then ensure | writes `disabled`, spawn | `PATCH /api/v1/hosts/terminal/`, or local when down | `{isOn:true, socket}` → the host | 200, 400, 404 unknown-host |
| `T stop` (action) | switch the terminal host off. Stop the daemon unless desktop is served | writes `disabled`, reads `hosts.live.json`, SIGTERM | `PATCH /api/v1/hosts/terminal/`, or local switch when down | `{isOn:false}` → the host, with `daemon` | 200, 400 |
| `T toggle` (action) | start or stop | as above | `GET /api/v1/hosts/` then `PATCH` | as above | 200 |
| `T status` (action) | print version, runtime, keys, daemon, hosts, backend, language, paths, rollback | reads lock, pidfile, `hosts.live.json`, `config.env` | local facts + `GET /api/v1/daemon/`, `/api/v1/hosts/`, `/api/v1/settings/` | → `{pid, plugin, startedAt, beatAt, slots, store}` etc. | 200 |
| `T show` (action, tab) | open the tab's expanded view as a herdr popup | herdr directly (`HerdrFleetPorts.show`) | `POST /api/v1/tabs/{tab}/_/open-view/` | `{}` → `{tab, isOpened:true}` | 202, 404 unknown-tab, 500 |
| `T column` (action, tab) | toggle this tab's column | `request` row, kind visibility | `POST /api/v1/tabs/{tab}/_/toggle-column/` | `{}` → `{tab, isColumnHidden, text}` | 200, 404 |
| `T columns` (action) | toggle every column | `request` row, target `all` | `POST /api/v1/tabs/_/toggle-column/` | `{}` → `{tab, isColumnHidden, text}` | 200 |
| `T refresh` (action, tab) | recap this tab now | `request` row, kind refresh | `POST /api/v1/tabs/{tab}/_/refresh/` | `{}` → `{tab, isQueued:true}` | 202, 400 |
| `T compact [--note]` (action, tab) | ask for a note if the setting says so, then queue a compaction | herdr popup, then `request` row | `POST /api/v1/compactions/`. With no note when the setting asks for one, the daemon opens the compaction popup and answers `{stage:"asking-note"}` | `{tab, pane?, note?}` → the compaction | 202, 400 note-too-long, 404 unknown-pane, 409 not-a-lane |
| `T configure` (action) | open the setup modal | herdr directly | `POST /api/v1/settings/_/open-editor/` | `{}` → `{tab, isOpened:true}` | 202, 409 setup-busy |
| `T backend <id> [model]` | write `TAB_RECAP_BACKEND` (and the model) | writes `config.env` | `PATCH /api/v1/settings/`. Local settings module when down | `{harness, "model.<b>"}` → settings + `saved`, `rejected` | 200, 400 |
| `T handoff --from --to [--note] [--refresh] [--from-closed --closed-at]` | queue a handoff and wait for its outcome | `request` row, then polls `handoff_answer` | `POST /api/v1/handoffs/`, then `GET /api/v1/handoffs/{id}/?wait=25` until answered or the deadline | `{tab, from, to, note?, isRefreshFirst, closed?}` → the handoff. Then `{state, outcome, reason, text}` | 202, 400, 404 unknown-pane, 409 handoff-refused. Exit codes from `exitCodeOf` unchanged |
| `T handoff --print` | print the handoff text | reads the store, transcripts, git, herdr tokens in the CLI | `POST /api/v1/handoffs/_/preview/` | → `{tab, from, to, text, info}` | 200, 404, 409 |
| `T handoff --list-closed` | list closed lanes of a tab | reads the store | `GET /api/v1/tabs/{tab}/closed-lanes/` | → `{results}` | 200 |
| `T autocompact` | print the decisions listing | reads the store | **Local and read-only**: a developer report (Q7) | → `{style, decisions, costUsd, text}` | 200 |
| `T rollback` | restore the store from a rollback point | reads and writes store files | **Local**: it needs the daemon stopped, and refuses while one runs | — | exit 0/1 |
| `T hooks install\|uninstall` | write the hook shims into the harness's settings | none | **Local**: it edits Claude's and Codex's settings, not the store (Q3) | — | exit 0/1/2/3 |
| `T mcp install\|uninstall` | register the agent-tools relay in Claude's MCP settings | none | **Local**, as `hooks install`: it edits Claude's settings, not the store. While `TAB_RECAP_AGENT_TOOLS` is off, `install` refuses with exit 3. `uninstall` still works. A bad word or an extra argument exits 2 | — | exit 0/1/2/3 |
| `T pane [tab] --mode` | exec the relay pane launcher | none (the pane then speaks the view protocol) | **Local**: it is a view client | — | exit |
| `T eval` | judge recorded recaps | read-only store | **Local**: offline developer tool | — | — |
| `bin/replay.ts`, `bin/autocompact-*.ts`, `bin/check-protocol-names.ts`, `bin/protocol-manifest.ts`, `bin/recall-eval.ts`, `bin/review-eval.ts` | replay, reports, protocol checks, the agent-tools recall and review evals (they write a run folder and use a scratch store) | read-only store or none | **Local**: offline developer tools on recorded data | — | — |
| `D ensure` | start the daemon (desktop host) unless off | spawn | **Local**, as `T ensure` | — | — |
| `D start` | switch the desktop host on | writes `desktop/disabled`, spawn | `PATCH /api/v1/hosts/desktop/`, local when down | as `T start` | 200 |
| `D stop` | switch the desktop host off | writes switch, SIGTERM | `PATCH /api/v1/hosts/desktop/`, local when down | as `T stop` | 200 |
| `D status` | hosts, daemon, state, rollback | reads files | as `T status` | — | 200 |
| `D refresh <tab>` | recap a tab now | `request` row | `POST /api/v1/tabs/{tab}/_/refresh/` | as `T refresh` | 202 |
| `D doc <tab>` | print the tab's document | reads the published file, else builds it from the store | `GET /api/v1/tabs/{tab}/` | → the document | 200, 404 unknown-tab |
| `D settings` | print the settings JSON | reads `config.env` | `GET /api/v1/settings/`. Local when down | → `{results, effectiveLocale}` | 200 |
| `D settings set k=v…` | save settings | writes `config.env`, queues rewrites | `PATCH /api/v1/settings/`. Local when down | `{id: value, …}` → `{results, effectiveLocale, saved, rejected, isRewriting}` | 200, 400 |

#### Panes

| Entry | Does today | Reaches the daemon today | Becomes |
| --- | --- | --- | --- |
| `column` pane (`src/pane/launch.mjs`) | draws the column, bar or modal | view protocol on `view.sock` | Unchanged. Its intents call the daemon commands (D3) |
| `setup` popup (`src/setup/launch.mjs`) | the settings modal | writes `config.env`, opens the store to queue rewrites | `GET` and `PATCH /api/v1/settings/` over the socket. The daemon queues the rewrites itself |
| `compact` popup (`src/compact/launch.mjs`) | asks for a note, then queues | opens the store, `request` row | `POST /api/v1/compactions/` over the socket |

#### The herdr-app mod

| Call | Today | Becomes |
| --- | --- | --- |
| health, index, tab document, events | Desktop API on `/v1/...` | The same calls on `/api/v1/...` with `X-Auth-Token` (MR 7). MR 8 removes the old paths |
| refresh | `POST …/refresh`, else `exec D refresh` on any failure | `POST /api/v1/tabs/{tab}/_/refresh/`. Fall back to the CLI only when the daemon is down, not on every non-ok answer |
| open lease | `PUT`/`DELETE …/open`, else `touch`/`rm` the marker | `POST` and `DELETE /api/v1/tabs/{tab}/lease/`. The marker stays as the down-daemon fallback |
| compact, needs reply, needs answer | Desktop API, no fallback | The new paths. `reply` sends its text in the body, plus an `Idempotency-Key`. With an older daemon it uses the old path, with the text in the query |
| compact-message, handoff-message | Desktop API | `POST /api/v1/compactions/_/preview/` and `POST /api/v1/handoffs/_/preview/` |
| settings read and save | `GET` and `PUT /v1/settings`. `exec D settings [set]` on `404` or when down | `GET` and `PATCH /api/v1/settings/`, with the same fallback |
| ensure | `exec D ensure` on every start | `GET /api/v1/health/` first. `exec D ensure` only when it fails |
| restart button | `exec D stop`, `start`, `ensure` | `POST /api/v1/daemon/_/restart/`. The execs only when the daemon is down |
| `printenv`, `xdg-open`, herdr focus | not the daemon | Unchanged |

#### Inside the daemon

| Caller | Today | Becomes |
| --- | --- | --- |
| Desktop API refresh and compact | insert a row, polled back | call `refresh` and `compact` |
| View pane intents `refresh`, `hide`, `compact` | observe. Compact inserts a row | call `refresh`, `toggleColumn`, `compact` |
| Autocompact | inserts a row with origin `auto` | calls `compact` |
| Pane-token compaction exchange | inserts a row with origin `request` | calls `compact` |
| Expanded view (curate) | inserts a `curate` row | calls `curate` (D9) |
| Settings save (`PUT /v1/settings`) | writes `config.env`, opens a second store connection | calls `saveSettings`, which writes through the config adapter and calls `refresh` for the rewrites |

#### Hooks

| Entry | Today | Becomes |
| --- | --- | --- |
| `POST /pre-compact/claude` on `hooks.sock` | the receiver answers `block` when tab-recap compacts the lane itself | Unchanged socket and route. The receiver reads through the same commands |
| Stop, SessionStart (harness-hooks routes) | the receiver records turn ends and rebinds | Unchanged socket and routes. Turn ends reach the fold as today |
| `UserPromptSubmit` (Claude only) | the receiver answers the change feed as context | Unchanged route. The feed reads the facts through the same commands |
| `POST /agent/mcp` | the agent tools: read the caller's facts, file a proposal, list proposals, serve the skills (`rpc`) | Unchanged socket and route (D3). The handlers call daemon commands |

### D12. What goes away, and what it buys

| Goes away | Buys |
| --- | --- |
| The `request` table, its `take…` methods and the 1 s request poll | No polling delay: a refresh or compaction starts when it is asked for. No hidden coupling between queues |
| `openCliStore` in every client: CLI, popups, `doc`, `handoff`, `autocompact` | One writer. No "store is newer or older than this CLI" errors in clients. No schema knowledge outside the daemon |
| The CLI reading lock files, pidfiles, `hosts.live.json` and `config.env` to report status | `status` says what the daemon says, and states it in one place |
| Settings logic in the CLI, the popup and the daemon | One module, in the daemon. The CLI's offline fallback calls the same module |
| The handoff CLI polling `handoff_answer` every 500 ms | A wait on the resource that answers when the state changes |
| A CLI that loads the whole tree | Tens of milliseconds per call (to be measured in MR 5) |

### D13. Security

- The socket is `0600` in a `0700` folder. TCP keeps the token (now in `X-Auth-Token`), the `Host` check, the body cap and the unauthenticated
  `health` that answers no secret. No CORS headers are sent, so a web page cannot read answers.
- Free text moves out of query strings (D5).
- Two calls type into a lane: `compactions` and `needs/…/reply`. The compaction is one of the two operator paths that
  `recap-prompt-boundary` names in `tab-recap/CLAUDE.md`. **The need reply is not**. It already exists in the Desktop API
  (it pastes the operator's text into the pane), but the red-line table does not list it. This change adds no new typing path.
- **The rule does not see the desktop typing today.** The reply and the desktop compaction type through herdr-core's
  `terminal.send` and `terminal.keys` (`src/adapters/desktop/constants.ts:16-17`). The rule
  `rules/recap-prompt-boundary.yml:24` matches only `agent.prompt` and `pane.send_*`. MR 5 widens the rule to the herdr-core
  methods, before the reply gets its new route. It also names the reply in the `recap-prompt-boundary` and
  `recap-never-types` rows.
- **The reply serves desktop tabs only in v1.** It types through the desktop host's fleet (`frontend.ts:108-115`). A tab that the
  terminal host owns gets `409008 unsupported`. So the new route adds no terminal typing path in silence.

### D14. Tests

They follow the house rule: in-process end-to-end tests over the public API, on fakes. No test starts a real daemon or CLI
process.

- **Router tests** start the router in the test process, on a temporary unix socket and on loopback TCP, with fake ports (as
  `test/desktop-api-support.ts` does today). They call it with `fetch`. One table drives both listeners, so each route is tested
  on both.
- **Thin CLI tests** call the entry function with fake I/O and a client pointed at the in-process router. Every command word
  is listed as API or local, and the list is checked against the route table.
- **Compatibility tests** replay the mod's current calls (query-string forms included) against the new router. They also run the new
  client against a router that lacks a feature, to prove the fallback.
- **Command tests** call each daemon command directly and check that the pane intent, the API route and the timer reach the
  same function. A rule (ast-grep or dependency-cruiser) forbids `bin/` and the popups from importing `src/adapters/db/`,
  except the offline developer tools and `rollback`.

### D15. The API names no harness

tab-recap follows any coding agent: `claude`, `codex`, `opencode`, and any kind the operator adds with
`TAB_RECAP_SCREEN_AGENTS`. The API keeps that promise:

- **No route, field name or error code names a harness.** A lane is addressed by its tab and pane, and a session by its
  session key. The agent's kind and the writer's harness appear only as **values** (`kind: "codex"`, the `harness` setting),
  never as a path segment or a field name.
- **Every route works for every kind.** When a kind cannot do something, the registry's **capability** answers, and the API
  turns that into `409 {"error":"unsupported", "detail": <the capability's reason>}`. A client never checks the kind itself.
  For example, compacting a lane whose kind is not compactable is refused this way.
- **Harness differences stay in adapters.** How a compaction reaches the agent (one prompt for codex and opencode, a typed
  line for claude) is decided behind the `compact` command, as today. `compact-message` answers the guidance for the lane's
  kind, and says which kind in a field.
- **Hook ingress and the agent tools are the harness-shaped edges, and they stay off `/api/v1/`.** Each harness sends its
  own hook payload (`/pre-compact/claude` and the `harness-hooks` routes on `hooks.sock`). That endpoint is an adapter. It
  turns each payload into a neutral event before the receiver sees it. The agent tools speak MCP and read their
  caller from a harness's environment (`CLAUDE_CODE_SESSION_ID`), so they are an adapter too. A new harness gets a new hook
  adapter or a relay of its own, never a new `/api/v1/` route.

### D16. The engine service comes later, behind the same API

The change `memory-engine` moves the ledger and the model jobs into an engine service in Kubernetes. Users sign in with
Authentik, and accepted facts become memories in Hindsight. This change does not wait for it. The two meet at four points:

- **This API stays the operator's API in both modes.** The engine is `local` (the `session-ledger` engine in-process on
  SQLite, as today) or `remote` (the engine service over HTTP). The CLI, the popups and the mod call the same `/api/v1/`
  routes either way. Only the daemon talks to the engine, through one async port (`memory-engine` D1, D3).
- **"The daemon is the only writer" (D1) narrows when the engine is remote.** The daemon stays the only writer of the edge
  state: `config.env`, the switches, `hosts.json`, the tab and column tables, the read cache and the outbox. The engine
  service writes the ledger. Nothing on the machine writes the ledger then.
- **Reads may come from a cache.** With a remote engine, the tab document and the feed of a session come from the
  daemon's read cache, which the engine's events fill. A route answers from the cache when the engine is offline. Only
  where no cached answer can exist does it answer `503004 engine-unreachable` (`memory-engine` D9).
- **A few additions, no changed route** (`memory-engine` D10, contract in `../memory-engine/api/daemon-api-additions.tsp`):
  - `GET`, `DELETE /api/v1/account/` and `POST /api/v1/account/_/login/`, for `tab-recap login`, `logout` and `whoami`.
    The daemon runs the device flow and holds the refresh token. The CLI never sees a token.
  - The settings `engine`, `engineUrl` and `memory`, and the backend `endpoint` with its URL, protocol and key variable.
  - The `features` `account`, `engine-remote` and `memory`, the event topics `account` and `engine`, and the error `503004`.

They arrive across `memory-engine`'s build steps 2 to 7, all after this change's MR 9: the setting `engine` in step 2, the
`endpoint` backend in step 3, the setting `memory` in step 4, the remote engine and `503004` in step 6, the account routes in
step 7.

## Migration

Each step is one merge request that ships alone. Old and new clients work at every step. A new client falls back on `404`
or on a missing feature. The daemon keeps taking request rows until no client writes them.

| MR | What | Label |
| --- | --- | --- |
| 1 | **The API moves up to the daemon.** The Desktop API, its bus and `api.json` start with the daemon, not with the desktop host. One bus and one `epoch` per daemon. The `Host` check comes before the token. Only the 12 `/v1` routes exist | `changelog::fixed` (the API answers with the desktop host off. A desktop reconnect keeps the port and the token) |
| 2 | **The daemon commands** (D1). Every in-daemon caller calls them: the Desktop API's refresh and compact, the pane intents, autocompact, the pane-token exchange and the expanded view's curation. Refresh goes to the tab's owner. The curate fix of D9, with the session-ledger contract change. The poll still takes rows from outside clients | `changelog::fixed` (the expanded view's story no longer waits behind a deferred run) |
| 3 | **The router and the conventions.** `src/wire/api/` holds the route table, the types, the parsers, the error cases and the client. `api.sock` and TCP serve one router through the middleware chain. Each listener's idle timeout is above the longest wait (D2). The 12 routes move to `/api/v1/`, and their `/v1` paths stay as aliases. Bodies are read. `health` gains `plugin` and `features`. `api.json` gains `socket` | `changelog::internal` |
| 4 | **Settings.** `GET` and `PUT /v1/settings` (on `main`) move to `GET` and `PATCH /api/v1/settings/`, and `_/open-editor/` is added. The document lists every setting the daemon reads, each with `appliesOn`, and a save answers `isRestartNeeded`. Saving is a daemon command with no second store connection. The rewrites call `refresh` | `changelog::added` |
| 5 | **The new routes.** Daemon, restart (with the successor fix of D10), hosts, the column toggles, the expanded view, compactions, handoffs with `wait`, closed lanes, the reply body and `Idempotency-Key`. The event topics `settings`, `hosts` and `daemon`. The wider typing rule of D13 lands first | `changelog::added` |
| 6 | **The thin clients.** `tab-recap` and `tab-recap-desktop` go through `api.sock`, with a fallback to the old path for one release. The popups use the socket. `handoff` waits on its resource. `ensure`, `start`, `stop`, `toggle` and `status` go through hosts and daemon, and `ensure` waits for `health`. A research study measures the start-up of a CLI call before and after | `changelog::changed` (a start is reported when the daemon answers) |
| 7 | **The mod** uses `/api/v1/` with `X-Auth-Token` and restarts through the API. It runs `ensure` only when `health` fails, and falls back on refresh only when the daemon is down | `changelog::changed` |
| 8 | **No more rows.** One release after MR 6 and MR 7, the daemon stops taking rows. The 1 s timer stays, because it also beats and follows the hosts. The `/v1` aliases and the client fallbacks go. The legacy import drops old `requests` files. The import rule of D14 lands | `changelog::internal` |
| 9 | **The `request` table goes.** One more release later, so a `rollback` to the release before MR 8 still reads its store | `changelog::internal` |

## Risks

| Risk | Mitigation |
| --- | --- |
| A daemon that is down makes most commands useless, where today a row would wait in the table for the next daemon | Commands say "not running" plainly. `refresh` and `column` matter only when a daemon runs. Settings work offline. (Q1) |
| The plugin is pinned per install, so the CLI and the daemon normally match. A self-roll window can still pair a new CLI with an old daemon, or the reverse | The `404`/feature fallback (D10) for one release. The daemon keeps taking rows until MR 8 |
| macOS allows 103 bytes in a socket path. `SOCKET_PATH_MAX` is 107 | MR 3 passes the limit in from `src/host`, because `process.platform` is banned elsewhere. Past it, the daemon serves TCP only. The same fix covers `view.sock` and `hooks.sock` |
| A listener closes a held request before its wait ends (Bun's 10 s idle default) | The idle-timeout rule of D2, and a router test that holds a request for the full cap on both listeners (MR 3) |
| A mod `fetch` cannot be cancelled while held, and streaming is untested | Keep long-poll for the mod. SSE only for socket clients, later (Q4) |
| In-memory idempotency keys are lost on restart | A restart answers accepted compactions and handoffs `interrupted` through the ask ledger, so a client retries knowingly. Keys only protect retries within one daemon's life |
| More work through one process | The daemon already runs every job. The API adds request handling of milliseconds, and each kind of work keeps its own queue (D9) |
| The curate fix changes the session-ledger contract | One option on `Engine.curate`, with a golden test that replays the 3.14.1 case first (MR 2) |
| Compactions start at once instead of on the next tick, so work can change order | The per-lane claim still holds one compaction per lane (MR 2 tests) |
| The contract in `api/main.tsp` and the code drift apart | A contract test reads `openapi.yaml` and checks that every path, method and error word is in the route table (MR 3) |
| A thin client and the daemon disagree on the route table | The table lives in one file both import, and the router tests run off it |

## Decisions the owner must make

| # | Question | Recommendation |
| --- | --- | --- |
| O1 | One transport or two? | **Two listeners, one router** (D2): the mod cannot use a unix socket, and the CLI should not read a token file on every call |
| O2 | Fold `view.sock` and `hooks.sock` into the API socket? | **No, not now** (D3). Same code path behind them, so there is nothing to gain and installed shims to break |
| O3 | What does a command do when no daemon runs? | **Fail plainly** for API commands. **Local** only for start, ensure, stop's switch, settings, rollback, hooks, pane and the developer tools |
| O4 | How long do old and new paths live side by side? | **One release** after the thin clients ship (MR 8) |
| O5 | Who words the output: daemon or CLI? | **The daemon** sends `text` in the operator's language, so the thin CLI loads no catalog |
| O6 | Should `show` and `configure` go through the daemon? | **Yes**: the daemon already opens both from pane intents, and the CLI then needs no herdr client |
| O7 | What does a compaction start answer? | **A list**, `202 {results, isAskingNote, text}`, one compaction per lane the ask reaches. Requiring `pane` would break the target setting |
| O8 | Where does the need reply work in v1? | **Desktop tabs only** (D13). Others get `409008 unsupported` |
| O9 | May MR 2 change the session-ledger contract for the curate fix? | **Yes** (D9). The fix belongs where the wait starts |
| O10 | How are the route types made? | **By hand in `src/wire/api/`**, with no dependencies, because `src/wire/` may import only `src/wire/` and Node (`.dependency-cruiser.cjs:54-57`). A contract test checks them against `openapi.yaml`. TypeSpec stays an authoring tool outside the repository |
| O11 | Where do the agent tools live? | **On `hooks.sock`, beside the hook routes** (D3, D15). They are a harness edge, not an API client. Proposals get an `/api/v1/` route only when the desktop shows them (D5) |
| O12 | Which settings does the settings document hold? | **Every setting the daemon reads**, each with `appliesOn` (D4). Today a save refuses the agent-tools, review and feed keys as `unknown` |

## Open questions

- **Q1.** Should `refresh` or `compact` with no daemon start one (as `ensure` does) or just fail? The design says fail.
- **Q2.** Should `POST /api/v1/daemon/_/restart/` exist at all, or should restart stay a CLI action (it is the one route that
  ends the server answering it)? The design keeps it, and ships it only with the successor fix (MR 5).
- **Q3.** Should `hooks install` go through the daemon? It writes the harness's settings, not tab-recap's. The design keeps it
  local.
- **Q4.** SSE for socket clients: wanted in v1, or later? The design says later.
- **Q5.** Answered: the compaction needs no new column. The API's UUIDv7 goes in the request's `answer` field
  (`ports/requests.ts:23-29`), as the pane-token exchange already does (`compact-requests.ts:117`), and in the ask ledger.
- **Q6.** Do lanes or session scopes need their own routes (`/api/v1/lanes/{pane}/`, `/api/v1/sessions/{key}/`)? No client
  asks for them. The tab document carries the lanes. They come through the growth rules of D5 when a client needs them.
- **Q7.** Is `autocompact` (the listing) an operator command or a developer report? The design treats it as a developer
  report: it stays local and read-only, like `eval`.
