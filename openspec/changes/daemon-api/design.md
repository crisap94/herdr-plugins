# Design: one daemon API for everything tab-recap does

## Context

Paths are under `tab-recap/` unless they say otherwise. Every row was checked in the code on `main` at 25f7cb81.

| Fact | Where |
| --- | --- |
| Two CLIs. `tab-recap`: show, compact, handoff, configure, start, startup, ensure, stop, toggle, status, column, columns, refresh, backend, rollback, plus `eval`, `autocompact`, and the slotted `hooks` and `pane`. `tab-recap-desktop`: ensure, start, stop, status, refresh, doc, `settings [set k=v…]` | `bin/run-command.ts`, `bin/command-table.ts`, `bin/run-desktop.ts` |
| A CLI call loads the whole tree before it decides anything (the launcher imports `bin/tab-recap.ts`, which imports every command) | `bin/tab-recap.mjs`, `bin/run-command.ts` imports |
| Five request kinds go through the `request` table: refresh, visibility, compact, curate, handoff. The daemon takes them on a 1 s timer | `src/adapters/db/requests.ts`, `src/daemon/run-daemon.ts` `poll`, `src/daemon/timing.ts` (`REQUEST_POLL_MS = 1000`) |
| Writers of request rows outside the daemon: the CLI (refresh, column, columns, compact, handoff), `tab-recap-desktop refresh`, the settings popup (rewrites after a language change), the compaction popup. The one-time legacy import also turns old `requests` files into rows | `bin/run-command.ts`, `bin/cli-actions.ts`, `bin/compact.ts`, `src/recap/application/handoff-request.ts`, `bin/run-desktop.ts`, `src/setup/run-setup.ts`, `src/compact/run-compact.ts`, `src/adapters/db/import/import-rows.ts` |
| Writers of request rows **inside** the daemon. The same daemon then polls these rows back. The writers are: the Desktop API's refresh and compact, the view pane's compact intent, autocompact, the pane-token compaction exchange, the expanded view's curate | `src/adapters/desktop/api/routes.ts`, `src/adapters/desktop/engine.ts`, `src/daemon/slots/view.ts`, `src/daemon/autocompact.ts`, `src/recap/application/compact-requests.ts`, `src/recap/application/expanded-view.ts` |
| `config.env` is written by `backend`, `settings set`, the settings popup, and (on `track/SW-settings-api`) by the daemon's `PUT /v1/settings`, which also opens a second store connection to queue the rewrites | `bin/run-command.ts`, `bin/desktop-settings.ts`, `src/setup/run-setup.ts`, branch diff |
| The handoff CLI queues a row, then polls the `handoff_answer` table every 500 ms for up to `HANDOFF_WAIT_MS` | `src/recap/application/handoff-request.ts`, `handoff-limits.ts` |
| Direct reads by clients. Daemon files: `daemon.lock`, `daemon.pid`, `daemon.beat`, `daemon.starting`, `daemon.stopping` (`stop` writes it before its SIGTERM, so an `ensure` does not respawn a daemon that is shutting down). Other files: `disabled` (both hosts), `hosts.json`, `hosts.live.json`, `merge-blocked`, rollback points, the published `index.json` and `<tab>.json`, `api.json` | `bin/commands/status.ts`, `bin/ensure-daemon.ts`, `bin/desktop-daemon.ts`, `bin/desktop-document.ts`, `desktop/mods/tab-recap/` |
| The **Desktop API**: `node:http` on `127.0.0.1`, ephemeral port, 32-byte bearer token, `Host` check, 64 KiB body cap, discovery in `api.json` (0600). Errors are `{error, detail?}` | `src/adapters/desktop/api/server.ts`, `discovery.ts`, `reply.ts`, `src/adapters/desktop/constants.ts` |
| Its events: an in-memory ring of 500 `{seq, topic, tab, at}`, topics `index`, `tab`, `notice` (no producer for `notice`). Long-poll `GET /v1/events?since=&wait=` (default 25 s, cap 28 s). A lost seq or a new daemon answers `reset` | `src/adapters/desktop/bus.ts`, `api/events.ts` |
| The view server: newline-delimited JSON on `<state>/view/view.sock`. A pane sends `hello`, `resize`, `key`, `tap`, `intent` (refresh, hide, show-modal, compact, configure), `ping`. The daemon pushes `frame`s | `src/daemon/view/server.ts`, `intents.ts`, `src/wire/view/protocol.ts` |
| The hooks endpoint: HTTP over `<state>/hooks/hooks.sock`, served by `@stateforge-labs/harness-hooks`. The plugin's own route is `POST /pre-compact/claude`. Stop and SessionStart go through the package's routes. Shims are `curl --unix-socket`, 5 s, fail-open. **There is no `/hook/claude` route** (the brief's name was wrong) | `src/adapters/hooks/endpoint.ts`, `src/wire/hooks/contract.ts`, `src/adapters/hooks/pre-compact-script.ts` |
| `ensure` returns `started` as soon as it spawns the daemon, before the daemon listens. A replace takes up to 45 s. A daemon whose beat is 3 min old is killed | `bin/ensure-daemon.ts` |
| Self-roll is a full restart: a waiter runs `ensure` after the old daemon exits. The TCP port and token change, the bus resets, view panes get `bye` | `src/daemon/slots/roll.ts`, `src/daemon/view/roll.ts` |
| One daemon serves both recap hosts. Each host has its own `disabled` switch. The daemon exits when both are off | `src/daemon/state.ts` `followHosts`, `bin/cli-actions.ts` `stop`, `bin/desktop-daemon.ts` |
| The mod: `fetch` to the Desktop API with a health check before every call (pid and `startedAt` must match `api.json`). It runs `exec` for `tab-recap-desktop ensure`, `stop`/`start` (restart), `settings`, `settings set`, `refresh` (fallback), and `touch`/`rm` of the `open.<tab>` marker (fallback). A mod has no raw sockets. Nobody ever tested whether its `fetch` can stream a response | `desktop/mods/tab-recap/api.js`, `commands.js`, `settings.js`. Study `docs/research/studies/2026-11-08-desktop-transport-cli-vs-socket` |

Prior art (outside research, summarised). Docker and Podman serve one HTTP API over a unix socket. File mode guards the socket. The
version is in the path, and a ping serves discovery. Tailscale uses a unix socket where it can and loopback TCP with a token where
it cannot. Syncthing's events are a long-poll resumed with `since=<id>`. These are the patterns this design follows.

## Goals and non-goals

**Goals.** One API. The daemon is the only process that runs tab-recap's logic and writes its store. Every client is thin. No
polling delay. One code path per action. A CLI that starts in tens of milliseconds.

**Non-goals.** Remote access. A new frame format for the view panes. Changing the hooks contract. Changing what any command
does or says.

## Decisions

### D1. The daemon is the only writer, behind one command layer

Inside the daemon, one module holds the **daemon commands**: `refresh`, `setColumn`, `compact`, `curate`, `handoff`,
`answerNeed`, `replyToNeed`, `saveSettings`, `switchHost`, `restart`. Each is a typed function with a sum-typed result.

Every caller calls the same function:

- the API handlers, on both listeners,
- the view server's pane intents,
- the daemon's own timers (autocompact, the pane-token compaction exchange),
- the expanded view (curate).

Nothing inserts a row in the `request` table any more. The table, its five `take…` methods and the 1 s `poll` of requests go
away at the end of the migration (D12, MR 10).

While the daemon runs, it is also the only writer of `config.env`, the `disabled` switches and `hosts.json`. The one exception
is bootstrapping. When no daemon runs, a **local command** may write `config.env` (settings), a `disabled` switch (stop,
start) or `hosts.json` (ensure). No daemon is reading those files at that moment, and the daemon reads them when it starts.

A second exception is temporary. For one release after the thin CLI ships, a new client can meet an older daemon. That client
runs the command's previous path (D10). That path still writes rows, `config.env` and switches. MR 10 ends it.

This keeps the layering. Commands live in `src/daemon/` (the composition root) and call application code and ports. Only
adapters write files.

### D2. Two listeners, one router

| Option | CLI | herdr-app mod | Popups (setup, compact) | View panes | Hooks |
| --- | --- | --- | --- | --- | --- |
| Loopback TCP + bearer + `api.json` (today) | Works, but every call reads a secret file and checks health first | **Works** (the spike passed) | Works, same cost as the CLI | Not needed | Possible, but shims would need the token |
| Unix socket only | **Best**: fixed path, no token, no discovery. Bun's `fetch` takes a `unix` option | **Impossible**: a mod has no raw sockets and `fetch` over a unix socket is undocumented | **Best** | Already unix (`view.sock`) | Already unix (`hooks.sock`) |
| Both, one router | Socket | TCP | Socket | Unchanged | Unchanged |

**Decision: both.** One router serves `<state>/api/api.sock` and the existing loopback TCP listener.

- **The socket** is created in a `0700` folder with mode `0600`, like `view.sock`. It needs no token: only the user can
  connect. Its path is fixed, so a client needs no discovery and survives a restart without reading anything.
- **The TCP listener** keeps the bearer token, the `Host` check, the ephemeral port and `api.json`. `api.json` gains a
  `socket` field, so one file describes both. The field is left out when the daemon serves TCP only.
- When the socket path is too long (107 bytes on Linux, as `SOCKET_PATH_MAX` says. macOS allows only 103, see Risks), the
  daemon logs it and serves TCP only. The thin client then falls back to `api.json`.
- `GET /v1/health` stays open on TCP and answers no secret.

### D3. The view server and the hooks endpoint stay where they are

They keep their sockets and protocols:

- **The view protocol** pushes terminal frames and takes keys. It is a stream of screens, not resources, and it already is a
  thin client.
- **The hooks shims** are installed in the person's Claude and Codex settings with the path of `hooks.sock` in them. Their
  route names belong to the external `harness-hooks` package. Moving them would break installed shims for no gain.

What changes is behind them. A pane's `refresh`, `hide` and `compact` intents call the same daemon commands as the API (D1).
The hooks receiver writes no request rows today, so it keeps calling what it calls. So there are three sockets and one TCP port, but one code path.

### D4. The resource model

Names come from `CONTEXT.md`. No identifier uses `summary`, `sidebar`, `panel`, `offset` or `worker`. Accepted work is named
after what it is (a **compaction**, a **handoff**) and never called a "job", because **Job** already means a model call.

| Resource | Routes | Notes |
| --- | --- | --- |
| Daemon | `GET /v1/health`, `GET /v1/daemon`, `POST /v1/daemon/restart` | `health` is the ping. `daemon` is the status. `restart` reuses the self-roll's successor |
| Recap hosts | `GET /v1/hosts`, `PUT /v1/hosts/{host}` | `host` is `terminal` or `desktop`. The body sets the switch and the herdr socket the caller sees |
| Tabs | `GET /v1/index`, `GET /v1/tabs/{tab}`, `POST /v1/tabs/{tab}/refresh`, `PUT`/`DELETE /v1/tabs/{tab}/open` | Unchanged from the Desktop API |
| Columns | `PUT /v1/tabs/{tab}/column`, `POST /v1/tabs/{tab}/column/toggle`, `PUT /v1/columns`, `POST /v1/columns/toggle` | **Hidden**, per tab and for every tab |
| Popups | `POST /v1/tabs/{tab}/modal`, `POST /v1/setup` | The daemon opens the expanded view or the setup modal through its fleet, as the pane intents already do |
| Needs | `POST /v1/tabs/{tab}/needs/{id}/answer`, `POST /v1/tabs/{tab}/needs/{id}/reply` | Unchanged. `reply` also takes its text in the body |
| Compactions | `GET /v1/tabs/{tab}/compact-message`, `POST /v1/tabs/{tab}/compactions`, `GET /v1/compactions/{id}` | `POST /v1/tabs/{tab}/compact` stays as an alias in `/v1` |
| Handoffs | `GET /v1/tabs/{tab}/handoff-message`, `GET /v1/tabs/{tab}/closed-lanes`, `POST /v1/handoffs`, `GET /v1/handoffs/{id}` | `handoff-message` gains `note` and the closed source |
| Settings | `GET /v1/settings`, `PUT /v1/settings` | As decided on `track/SW-settings-api` |
| Autocompact | `GET /v1/autocompact` | The decisions listing `tab-recap autocompact` prints. Only if Q7 makes it an operator command |
| Events | `GET /v1/events` | D7 |

Curations have no route. Only the daemon starts the curator (D9). Lanes and sessions appear inside the tab document and the
index, as they do today. They get no routes of their own until a client needs one (open question Q6).

### D5. Conventions

- **Version.** Everything lives under `/v1`. Changes inside `/v1` only add things: a new route, a new optional field, a new
  error code. A breaking change gets `/v2`, served next to `/v1` for at least one release.
- **Feature list.** `GET /v1/health` answers `{ok, version: 1, plugin, pid, startedAt, seq, features: [...]}`. `version`
  stays the API version, so today's mod keeps working. `plugin` is the code version the daemon started with. `features` names
  each route group the daemon serves (`settings`, `hosts`, `compactions`, `handoffs`, …). A client checks a feature, not a
  version number.
- **JSON.** Request and response bodies are JSON objects, `content-type: application/json`. Field names are lowerCamel. Times
  are milliseconds since the epoch (`at`, `startedAt`), as today. Ids are the plugin's own: tab and pane ids as herdr gives them,
  UUIDv7 for compactions and handoffs (as `HandoffId` already is). Free text goes in the body, never in the query string.
  (Today `reply` puts the operator's text in the URL, where logs can see it.) The old query forms keep working in `/v1`.
- **Errors.** Always `{"error": "<code>", "detail"?: "<text>"}` with a fitting status. The codes are today's `ApiFailure` list
  plus `unknown-compaction`, `unknown-handoff`, `unknown-host`, `setup-busy`, `not-a-lane`, `unsupported` (D15),
  `daemon-stopping`. `detail` is for
  people. Clients branch on `error` only.
- **Words for people.** A response that a CLI prints carries a `text` field, already in the operator's language. The thin
  client prints it and loads no catalog. It keeps a tiny catalog of its own only for "the daemon is not running" and usage
  lines.
- **Idempotency.** `POST` requests that start something (`compactions`, `handoffs`, `needs/…/reply`) take an optional
  `Idempotency-Key` header. The daemon remembers each key and its response for 10 minutes in memory. A repeat gets the same
  response and starts nothing. This matters most for `reply`, which types into a lane: a retried request must not type twice.
  `PUT` and `DELETE` are idempotent by shape. `refresh` and the toggles are not keyed: a second refresh is coalesced, and a
  toggle is meant to flip.

### D6. Which calls are synchronous, accepted, or streamed

| Kind | Status | Calls |
| --- | --- | --- |
| Synchronous read | `200` | health, daemon, hosts, index, tab document, compact-message, handoff-message, closed-lanes, settings, autocompact |
| Synchronous write | `200` or `204` | open lease, column and columns, needs answer, settings save, host switch |
| Accepted | `202` with the resource | refresh `{queued}`, compactions `{id, stage}`, handoffs `{id, state}`, needs reply `{replied, id}`, modal, setup, daemon restart |
| Wait on a resource | `200` after up to `wait` seconds | `GET /v1/compactions/{id}?wait=` and `GET /v1/handoffs/{id}?wait=` answer as soon as the resource changes, or when `wait` runs out (cap 28 s, like events) |
| Stream | long-poll | `GET /v1/events` |

An accepted resource settles to a terminal state. A compaction moves through the stages the store already records (`briefing`,
`compacting`, `restoring`, then `compacted`, `failed`, `unconfirmed` or `skipped`), after `queued` (or `joined`, when a
compaction for that lane already runs). A handoff moves `queued → taken → answered` with the outcome and reason the
`handoff_answer` table holds today. The existing ask ledger (`ask` table) records both. A restart answers them
`interrupted` the way `restartAnswers` does now. A client then does not wait on an id that the new daemon does not know.

### D7. One event stream

The contract stays the long-poll the mod already uses: `GET /v1/events?since=<seq>&wait=<s>`, answering
`{seq, epoch, reset, events: [{seq, topic, tab, id, at}]}`.

- **Events say what changed. They don't carry the data.** A client re-reads the resource. This keeps events small and the ring
  cheap, and a client that misses events loses nothing but time.
- **Topics.** Today's `index`, `tab` and `notice`, plus `compaction` (stage changed, `id` set), `handoff` (state changed),
  `settings` (saved), `hosts` (a switch or state changed) and `daemon` (stopping, restarting). A lane's status, a need closed
  and a new story already arrive as `tab`, because the tab document is republished.
- **Filtering.** An optional `topics=compaction,handoff` keeps a CLI waiting on one handoff from waking on every recap.
- **Resume.** A client keeps the last `seq` and `epoch`. A new `epoch` (a new daemon) or `reset: true` (the ring lost that
  seq) means: reload everything you show, then continue from the answered `seq`.
- **Server-Sent Events** (`Accept: text/event-stream`, `id:` = seq, resume with `Last-Event-ID`) would suit the CLI and
  `curl -N`. It is left out of this change because no client needs it yet and the mod cannot use it (open question Q4).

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

### D10. The lifecycle as a thin client sees it

| What the client finds | How it knows | What it does |
| --- | --- | --- |
| No daemon | connecting to `api.sock` fails (`ENOENT` or `ECONNREFUSED`) and no lock holder is alive | API commands print "not running" and exit 1. `ensure`, `startup`, `start` start one (local). `stop` writes the switch (local). `settings` and `backend` run the local settings module |
| A daemon starting | lock held, socket not answering yet | Retry the connection every 100 ms for up to 11 s (today's `STARTING_WAIT_MS`), then say "starting" |
| A daemon stopping or rolling | `503 daemon-stopping`, or the connection drops | Idempotent calls retry for up to 2 s. Others say "restarting, try again" |
| An older daemon | `health.plugin` is older than the client's code, or a route answers `404 not-found`, or `features` lacks the group | For one release: fall back to today's path for that command. After that: say `daemon vX — restart`, as the column does, and `ensure` replaces it |
| A newer daemon | `health.plugin` is newer | Proceed: `/v1` only adds |
| A running daemon | `health` answers | Call the route |

**`ensure`, `startup`, `start`, `stop` and `status`:**

- **`ensure` and `startup`** stay local commands, because they must work with no daemon. They ask `GET /v1/health` and
  `GET /v1/hosts` first. If the daemon is current and serves this host on this herdr socket, they are done. Otherwise they run
  today's `ensureDaemon` (spawn, or replace). They then **wait until `health` answers** (up to 11 s), which fixes "started
  before listening". With a running daemon, the caller's herdr socket goes in `PUT /v1/hosts/{host}`, not in `hosts.json`.
- **`start`** sends `PUT /v1/hosts/{host} {"switch": "on"}` when a daemon runs. Otherwise it writes the switch and runs `ensure`.
- **`stop`** sends `PUT /v1/hosts/{host} {"switch": "off"}`. The daemon writes the switch, closes that host's columns, and
  exits only when both hosts are off. Before it exits it writes `daemon.stopping` itself, as `stop` does today before its
  SIGTERM, so an `ensure` fired by `pane.agent_detected` does not respawn it. The answer says which: `{"daemon": "serving-other"}` or `{"daemon": "stopping"}`. With no
  daemon, `stop` writes the switch locally.
- **`toggle`** reads `GET /v1/hosts` and sends the opposite switch.
- **`status`** prints local facts (Bun, runtime, bound keys, state and config paths, rollback point) and, when the daemon
  answers, `GET /v1/daemon`, `/v1/hosts` and `/v1/settings`. With no daemon it prints what it can and says so. It no longer
  reads lock files or `hosts.live.json`.

**Two hosts, one daemon.** Each request that concerns a host names it: `PUT /v1/hosts/{host}`, and the tab's owner
(`tab_host`) for tab routes. The daemon routes a tab command to the host that owns the tab, as `router.pushTo` does now.

**Self-roll and restart.** The socket path survives a restart, so the CLI only retries. The mod already rediscovers the port
and token after a failed health check. Its long-poll sees a new `epoch` and reloads. `POST /v1/daemon/restart` replaces the
mod's `stop` + `start` exec, using the self-roll's successor mechanism, and answers `202` before the daemon goes.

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
| `T start` (action) | switch the terminal host on, then ensure | writes `disabled`, spawn | `PUT /v1/hosts/terminal`, or local when down | `{switch:"on", socket}` → `{host, switch, state}` | 200, 400, 404 unknown-host |
| `T stop` (action) | switch the terminal host off. Stop the daemon unless desktop is served | writes `disabled`, reads `hosts.live.json`, SIGTERM | `PUT /v1/hosts/terminal`, or local switch when down | `{switch:"off"}` → `{host, switch, daemon}` | 200, 400 |
| `T toggle` (action) | start or stop | as above | `GET /v1/hosts` then `PUT` | as above | 200 |
| `T status` (action) | print version, runtime, keys, daemon, hosts, backend, language, paths, rollback | reads lock, pidfile, `hosts.live.json`, `config.env` | local facts + `GET /v1/daemon`, `/v1/hosts`, `/v1/settings` | → `{pid, plugin, startedAt, beatAt, slots, store}` etc. | 200 |
| `T show` (action, tab) | open the tab's expanded view as a herdr popup | herdr directly (`HerdrFleetPorts.show`) | `POST /v1/tabs/{tab}/modal` | `{}` → `{opened:true}` | 202, 404 unknown-tab, 500 |
| `T column` (action, tab) | toggle this tab's column | `request` row, kind visibility | `POST /v1/tabs/{tab}/column/toggle` | `{}` → `{hidden, text}` | 200, 404 |
| `T columns` (action) | toggle every column | `request` row, target `all` | `POST /v1/columns/toggle` | `{}` → `{hidden, text}` | 200 |
| `T refresh` (action, tab) | recap this tab now | `request` row, kind refresh | `POST /v1/tabs/{tab}/refresh` | `{}` → `{queued:true}` | 202, 400 |
| `T compact [--note]` (action, tab) | ask for a note if the setting says so, then queue a compaction | herdr popup, then `request` row | `POST /v1/tabs/{tab}/compactions`. With no note when the setting asks for one, the daemon opens the compaction popup and answers `{stage:"asking-note"}` | `{pane, note?}` → `{id, stage, text}` | 202, 400 note-too-long, 404 unknown-pane, 409 not-a-lane |
| `T configure` (action) | open the setup modal | herdr directly | `POST /v1/setup` | `{tab?}` → `{opened:true}` | 202, 409 setup-busy |
| `T backend <id> [model]` | write `TAB_RECAP_BACKEND` (and the model) | writes `config.env` | `PUT /v1/settings`. Local settings module when down | `{set:{harness, "model.<b>"}}` → settings + `saved`, `rejected` | 200, 400 |
| `T handoff --from --to [--note] [--refresh] [--from-closed --closed-at]` | queue a handoff and wait for its outcome | `request` row, then polls `handoff_answer` | `POST /v1/handoffs`, then `GET /v1/handoffs/{id}?wait=25` until answered or the deadline | `{tab, from, to, note?, refreshFirst, closed?}` → `{id, state}`. Then `{state, outcome, reason, text}` | 202, 400, 404 unknown-pane, 409 handoff-refused. Exit codes from `exitCodeOf` unchanged |
| `T handoff --print` | print the handoff text | reads the store, transcripts, git, herdr tokens in the CLI | `GET /v1/tabs/{tab}/handoff-message?from&to&note&closedAt` | → `{kind:"handoff", text, info?}` | 200, 404, 409 |
| `T handoff --list-closed` | list closed lanes of a tab | reads the store | `GET /v1/tabs/{tab}/closed-lanes` | → `{lanes:[…], text}` | 200 |
| `T autocompact` | print the decisions listing | reads the store | **Local and read-only** until Q7 has an answer. Then perhaps `GET /v1/autocompact?limit=` | → `{style, decisions, costUsd, text}` | 200 |
| `T rollback` | restore the store from a rollback point | reads and writes store files | **Local**: it needs the daemon stopped, and refuses while one runs | — | exit 0/1 |
| `T hooks install\|uninstall` | write the hook shims into the harness's settings | none | **Local**: it edits Claude's and Codex's settings, not the store (Q3) | — | exit 0/1/2/3 |
| `T pane [tab] --mode` | exec the relay pane launcher | none (the pane then speaks the view protocol) | **Local**: it is a view client | — | exit |
| `T eval` | judge recorded recaps | read-only store | **Local**: offline developer tool | — | — |
| `bin/replay.ts`, `bin/autocompact-*.ts`, `bin/check-protocol-names.ts`, `bin/protocol-manifest.ts` | replay, reports, protocol checks | read-only store or none | **Local**: offline developer tools on recorded data | — | — |
| `D ensure` | start the daemon (desktop host) unless off | spawn | **Local**, as `T ensure` | — | — |
| `D start` | switch the desktop host on | writes `desktop/disabled`, spawn | `PUT /v1/hosts/desktop`, local when down | as `T start` | 200 |
| `D stop` | switch the desktop host off | writes switch, SIGTERM | `PUT /v1/hosts/desktop`, local when down | as `T stop` | 200 |
| `D status` | hosts, daemon, state, rollback | reads files | as `T status` | — | 200 |
| `D refresh <tab>` | recap a tab now | `request` row | `POST /v1/tabs/{tab}/refresh` | as `T refresh` | 202 |
| `D doc <tab>` | print the tab's document | reads the published file, else builds it from the store | `GET /v1/tabs/{tab}` | → the document | 200, 404 unknown-tab |
| `D settings` | print the settings JSON | reads `config.env` | `GET /v1/settings`. Local when down | → `{locale, settings}` | 200 |
| `D settings set k=v…` | save settings | writes `config.env`, queues rewrites | `PUT /v1/settings`. Local when down | `{set:{…}}` → `{…, saved, rejected, rewrites?}` | 200, 400 |

#### Panes

| Entry | Does today | Reaches the daemon today | Becomes |
| --- | --- | --- | --- |
| `column` pane (`src/pane/launch.mjs`) | draws the column, bar or modal | view protocol on `view.sock` | Unchanged. Its intents call the daemon commands (D3) |
| `setup` popup (`src/setup/launch.mjs`) | the settings modal | writes `config.env`, opens the store to queue rewrites | `GET` and `PUT /v1/settings` over the socket. The daemon queues the rewrites itself |
| `compact` popup (`src/compact/launch.mjs`) | asks for a note, then queues | opens the store, `request` row | `POST /v1/tabs/{tab}/compactions` over the socket |

#### The herdr-app mod

| Call | Today | Becomes |
| --- | --- | --- |
| health, index, tab document, events | Desktop API | Unchanged |
| refresh | `POST …/refresh`, else `exec D refresh` on any failure | Unchanged route. Fall back to the CLI only when the daemon is down, not on every non-ok answer |
| open lease | `PUT`/`DELETE …/open`, else `touch`/`rm` the marker | Unchanged. The marker stays as the down-daemon fallback |
| compact, needs reply, needs answer | Desktop API, no fallback | Unchanged. `reply` sends its text in the body **and** the query for one release (an older daemon reads only the query), plus an `Idempotency-Key` |
| compact-message, handoff-message | Desktop API | Unchanged |
| settings read and save | `exec D settings [set]` | `GET`/`PUT /v1/settings`, CLI on 404 or when down (`track/HOST-settings-states`) |
| ensure | `exec D ensure` on every start | `GET /v1/health` first. `exec D ensure` only when it fails |
| restart button | `exec D stop`, `start`, `ensure` | `POST /v1/daemon/restart`. The execs only when the daemon is down |
| `printenv`, `xdg-open`, herdr focus | not the daemon | Unchanged |

#### Inside the daemon

| Caller | Today | Becomes |
| --- | --- | --- |
| Desktop API refresh and compact | insert a row, polled back | call `refresh` and `compact` |
| View pane intents `refresh`, `hide`, `compact` | observe. Compact inserts a row | call `refresh`, `setColumn`, `compact` |
| Autocompact | inserts a row with origin `auto` | calls `compact` |
| Pane-token compaction exchange | inserts a row with origin `request` | calls `compact` |
| Expanded view (curate) | inserts a `curate` row | calls `curate` (D9) |
| Settings save (settings branch) | writes `config.env`, opens a second store connection | calls `saveSettings`, which writes through the config adapter and calls `refresh` for the rewrites |

#### Hooks

| Entry | Today | Becomes |
| --- | --- | --- |
| `POST /pre-compact/claude` on `hooks.sock` | the receiver answers `block` when tab-recap compacts the lane itself | Unchanged socket and route. The receiver reads through the same commands |
| Stop, SessionStart (harness-hooks routes) | the receiver records turn ends and rebinds | Unchanged socket and routes. Turn ends reach the fold as today |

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

- The socket is `0600` in a `0700` folder. TCP keeps the bearer token, the `Host` check, the body cap and the unauthenticated
  `health` that answers no secret. No CORS headers are sent, so a web page cannot read answers.
- Free text moves out of query strings (D5).
- Two calls type into a lane: `compactions` and `needs/…/reply`. The compaction is one of the two operator paths that
  `recap-prompt-boundary` names in `tab-recap/CLAUDE.md`. **The need reply is not**. It already exists in the Desktop API
  (it pastes the operator's text into the pane), but the red-line table does not list it. This change adds no new typing path.
  MR 4 must name the reply in the `recap-prompt-boundary` and `recap-never-types` rows, so the rule matches the code.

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
- **Hook ingress is the one harness-shaped edge, and it stays off `/v1`.** Each harness sends its own hook payload
  (`/pre-compact/claude` and the `harness-hooks` routes on `hooks.sock`). That endpoint is an adapter. It turns each payload
  into a neutral event before the receiver sees it. A new harness gets a new hook adapter, never a new `/v1` route.

## Migration

Each step is one merge request that ships alone. Old and new clients work at every step. A new client falls back on `404`. The
daemon keeps taking request rows until the last client stops writing them.

| MR | What | Label |
| --- | --- | --- |
| 1 | The daemon commands. Every in-daemon caller (Desktop API refresh and compact, pane intents, autocompact, the pane-token exchange, the curate path) calls them. The poll still takes rows from outside clients | `changelog::changed` (actions inside the daemon start without the 1 s wait) |
| 2 | The route table moves to `src/wire/api/`. `api.sock` serves the same router. `health` gains `plugin` and `features`. `api.json` gains `socket` | `changelog::internal` |
| 3 | The settings branch lands. `saveSettings` becomes a daemon command: no second store connection, the rewrites call `refresh` | `changelog::internal` |
| 4 | New routes, added only: hosts, daemon, restart, column and columns, modal, setup, compactions (body form and resource), handoffs, closed-lanes, autocompact. Body forms for `reply` and `compact`. `Idempotency-Key` | `changelog::added` |
| 5 | The thin CLI entry for `tab-recap`, with a fallback to the old path on `404` or a missing feature. Startup measured before and after (a research study) | `changelog::changed` |
| 6 | `tab-recap-desktop` thin. The mod: restart through the API, `ensure` only when health fails, refresh falls back only when down | `changelog::changed` |
| 7 | The setup and compaction popups use the socket | `changelog::internal` |
| 8 | The handoff over the API: the CLI waits on the resource. Events gain `compaction`, `handoff`, `settings`, `hosts`, `daemon` and the `topics` filter | `changelog::changed` |
| 9 | `ensure`, `start`, `stop`, `toggle`, `status` through the API, with `ensure` waiting for `health` | `changelog::fixed` (a start is reported when the daemon answers) |
| 10 | No client writes request rows, one release after MR 5–9. The daemon stops polling. The legacy import stops turning old `requests` files into rows (it drops them). A migration drops the `request` table. The import rule of D14 lands | `changelog::internal` |

## Risks

| Risk | Mitigation |
| --- | --- |
| A daemon that is down makes most commands useless, where today a row would wait in the table for the next daemon | Commands say "not running" plainly. `refresh` and `column` matter only when a daemon runs. Settings work offline. (Q1) |
| The plugin is pinned per install, so the CLI and the daemon normally match. A self-roll window can still pair a new CLI with an old daemon, or the reverse | The `404`/feature fallback (D10) for one release. The daemon keeps polling rows until MR 10 |
| macOS allows 103 bytes in a socket path. `SOCKET_PATH_MAX` is 107 | MR 2 makes the limit per OS through the `Host` port and falls back to TCP |
| A mod `fetch` cannot be cancelled while held, and streaming is untested | Keep long-poll for the mod. SSE only for socket clients, later (Q4) |
| In-memory idempotency keys are lost on restart | A restart answers accepted compactions and handoffs `interrupted` through the ask ledger, so a client retries knowingly. Keys only protect retries within one daemon's life |
| More work through one process | The daemon already runs every job. The API adds request handling of milliseconds, and each kind of work keeps its own queue (D9) |
| A thin client and the daemon disagree on the route table | The table lives in one file both import, and the router tests run off it |

## Decisions the owner must make

| # | Question | Recommendation |
| --- | --- | --- |
| O1 | One transport or two? | **Two listeners, one router** (D2): the mod cannot use a unix socket, and the CLI should not read a token file on every call |
| O2 | Fold `view.sock` and `hooks.sock` into the API socket? | **No, not now** (D3). Same code path behind them, so there is nothing to gain and installed shims to break |
| O3 | What does a command do when no daemon runs? | **Fail plainly** for API commands. **Local** only for start, ensure, stop's switch, settings, rollback, hooks, pane and the developer tools |
| O4 | How long do old and new paths live side by side? | **One release** after the thin CLI ships (MR 10) |
| O5 | Who words the output: daemon or CLI? | **The daemon** sends `text` in the operator's language, so the thin CLI loads no catalog |
| O6 | Should `show` and `configure` go through the daemon? | **Yes**: the daemon already opens both from pane intents, and the CLI then needs no herdr client |

## Open questions

- **Q1.** Should `refresh` or `compact` with no daemon start one (as `ensure` does) or just fail? The design says fail.
- **Q2.** Should `POST /v1/daemon/restart` exist at all, or should restart stay a CLI action (it is the one route that ends the
  server answering it)?
- **Q3.** Should `hooks install` go through the daemon? It writes the harness's settings, not tab-recap's. The design keeps it
  local.
- **Q4.** SSE for socket clients: wanted in v1, or later?
- **Q5.** Do the compaction resources need a column in `compaction` records to carry the API's id, or is the ask ledger's id
  enough? To be settled in MR 4 with the schema owner.
- **Q6.** Do lanes or session scopes need their own routes (`/v1/lanes/{pane}`, `/v1/sessions/{key}`), or are the tab
  document and the index enough for every client today? No current client asks for them.
- **Q7.** Is `autocompact` (the listing) an operator command or a developer report? Until this is answered it stays local
  and read-only, like `eval`. If it is an operator command, it moves to `GET /v1/autocompact`.
