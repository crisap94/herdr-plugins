## Purpose

The daemon API is the one way every tab-recap client asks the daemon to read or do something. The clients are the CLIs, the
plugin's actions, events and popup panes, the herdr-app mod and the agent hooks. The daemon is the only process that runs
tab-recap's logic and writes its store. Every client is a thin client of this API.

## ADDED Requirements

### Requirement: The daemon is the only writer while it runs

While a daemon runs, no other process SHALL write the plugin's store, `config.env`, a recap host's `disabled` switch or
`hosts.json`. The one exception is a client's fallback path for an older daemon during the one release after the thin CLI
ships. A client SHALL ask the daemon through the API instead. When no daemon runs, a local command MAY write `config.env`, a `disabled`
switch or `hosts.json`, and nothing else.

#### Scenario: Saving a setting with the daemon running

- **WHEN** `tab-recap-desktop settings set locale=es` runs while a daemon answers on the API socket
- **THEN** the command SHALL send `PATCH /api/v1/settings/` and SHALL NOT open `config.env` itself

#### Scenario: Saving a setting with no daemon

- **WHEN** the same command runs and no daemon answers
- **THEN** the command SHALL save through the local settings module and print the same JSON

### Requirement: The settings document holds every setting

`GET /api/v1/settings/` SHALL list every setting that the daemon reads, not only the ones the setup modal shows. Each setting
SHALL say when a change takes effect, as `appliesOn` `now` or `restart`. A save SHALL answer `isRestartNeeded: true` when it
changed a setting that applies on restart. A value outside a setting's choices SHALL come back in `rejected` with `why`
`invalid`.

#### Scenario: Turning the agent tools on

- **WHEN** a client sends `PATCH /api/v1/settings/` with `TAB_RECAP_AGENT_TOOLS` set to `on`
- **THEN** the daemon SHALL save it, list it in `saved`, and answer `isRestartNeeded: true`

#### Scenario: A model that is not in the list

- **WHEN** a client saves a value for a `choice` setting that is not in its `options` and does not allow another value
- **THEN** the daemon SHALL leave `config.env` as it is and answer the setting in `rejected` with `why` `invalid`

### Requirement: One command layer serves every caller

Each action the daemon performs for a client SHALL be one daemon command. The actions are:

- refresh a tab
- toggle a column
- compact a lane
- curate a tab
- hand off
- answer or reply to a need
- save settings
- switch a recap host
- restart

The API handlers, the view
server's pane intents and the daemon's own timers SHALL call that command. No caller SHALL insert a row in
the `request` table for the daemon to poll back.

#### Scenario: A pane's refresh and the API's refresh

- **WHEN** a column pane sends the `refresh` intent, and separately a client sends `POST /api/v1/tabs/{tab}/_/refresh/`
- **THEN** both SHALL reach the same `refresh` command, and neither SHALL wait for a timer tick

#### Scenario: Curating when the expanded view opens

- **WHEN** the expanded view of a tab is read and its story is stale
- **THEN** the daemon SHALL call the `curate` command directly, with at most one curation per scope at a time
- **AND** the curation SHALL NOT wait unseen behind a deferred recap run

### Requirement: Two listeners serve one router

From its start, whatever recap host is on, the daemon SHALL serve the same routes on two listeners. The first is a unix socket at `<state>/api/api.sock` (mode `0600`,
in a `0700` folder, no token). The second is a loopback TCP listener (token in `X-Auth-Token`, `Host` check, discovery in `api.json`).
`GET /api/v1/health/` SHALL need no token on
either listener and SHALL answer no secret.

#### Scenario: The CLI on the socket

- **WHEN** the CLI calls `GET /api/v1/daemon/` over the API socket with no `X-Auth-Token` header
- **THEN** the daemon SHALL answer `200`

#### Scenario: A socket path that is too long

- **WHEN** the path of `api.sock` is longer than the platform allows
- **THEN** the daemon SHALL serve TCP only, and `api.json` SHALL have no `socket` field

#### Scenario: A wait longer than the idle default

- **WHEN** a client sends `GET /api/v1/events/?wait=28` on either listener and nothing happens for 28 s
- **THEN** the listener SHALL keep the request open, and the daemon SHALL answer it when the wait runs out

#### Scenario: A TCP call without the token

- **WHEN** a client calls `GET /api/v1/tabs/` over TCP without the token
- **THEN** the daemon SHALL answer `401` with `code` `401001` and `error` `unauthorized`

### Requirement: Routes are versioned and only grow inside a version

Every route SHALL live under `/api/v1/`. Inside `/api/v1/` a change SHALL only add a route, an optional field or an error code.
`GET /api/v1/health/` SHALL answer `isOk`, `version` (the API version), `plugin` (the code version the daemon started with), `pid`,
`startedAt`, `seq` and `features` (the route groups it serves).

#### Scenario: A client checks a feature

- **WHEN** a client needs the handoff routes and `features` does not list `handoffs`
- **THEN** the client SHALL treat the daemon as older and take its fallback

### Requirement: The API names no harness

No `/api/v1/` route, field name or error code SHALL name a harness or an agent kind. Lanes SHALL be addressed by tab and pane, and
a kind or harness SHALL appear only as a field value. When a lane's kind cannot do what a route asks, the daemon SHALL answer
`409` with `code` `409008`, `error` `unsupported` and the registry capability's reason as `detail`. Harness-specific hook payloads SHALL be
taken only by the hooks endpoint, never by a `/api/v1/` route.

#### Scenario: Compacting a lane whose kind is not compactable

- **WHEN** a client sends `POST /api/v1/compactions/` for a lane whose registered kind is not compactable
- **THEN** the daemon SHALL answer `409` with `error` `unsupported` and SHALL NOT type into the lane

#### Scenario: A kind the operator added

- **WHEN** a client sends `POST /api/v1/tabs/{tab}/_/refresh/` for a tab whose only lane is a kind added with
  `TAB_RECAP_SCREEN_AGENTS`
- **THEN** the daemon SHALL accept it through the same route as for any other kind

### Requirement: The agent tools stay on the hooks endpoint

The agent tools SHALL be served by `POST /agent/mcp` on `hooks.sock`, beside the hook routes, because they speak MCP and read
their caller from a harness's environment. No `/api/v1/` route SHALL take an agent tool call.

#### Scenario: The agent tools

- **WHEN** a Claude agent calls a recap tool through the relay
- **THEN** the relay SHALL reach `POST /agent/mcp` on `hooks.sock`, and no `/api/v1/` route SHALL take the call

#### Scenario: Claude Code reads the skills

- **WHEN** Claude Code asks the relay for an MCP method other than `initialize`, `server/discover`, `ping`, `tools/list` and
  `tools/call`
- **THEN** the relay SHALL forward it as `{kind: "rpc"}` to `POST /agent/mcp` on `hooks.sock`, and no `/api/v1/` route SHALL
  take it

### Requirement: Errors have one shape

Every error response SHALL be a JSON object `{code, error, message, detail?}` with a status that fits it. `code` SHALL be the
HTTP status times 1000 plus a case number. `error` SHALL name the same case as a stable word. `message` SHALL be text for
people. For `400001`, `detail` SHALL map each bad field to a list of messages. Clients SHALL branch on `code` or `error`, and
SHALL NOT branch on `message`.

#### Scenario: An unknown route

- **WHEN** a client calls a path the daemon does not serve
- **THEN** the daemon SHALL answer `404` with `code` `404001` and `error` `not-found`

#### Scenario: A body with a bad field

- **WHEN** a client sends `POST /api/v1/compactions/` with a `note` longer than 280 characters
- **THEN** the daemon SHALL answer `400` with `code` `400001`, `error` `validation` and `detail.note` as a list of messages

### Requirement: Paths and methods follow one pattern

A collection SHALL be `/api/v1/{collection}/`, an item `/api/v1/{collection}/{id}/`, a sub-resource
`/api/v1/{collection}/{id}/{sub}/` and a singleton `/api/v1/{name}/`. Work that is not a field change SHALL be a `POST` to
`_/{verb}/` after an item or a collection. `GET` SHALL change nothing. `PATCH` SHALL change only the given fields. `DELETE`
SHALL only end a thing that a client made. `PUT` SHALL NOT be used. Every path SHALL end with `/`, and the daemon SHALL also
take it without.

#### Scenario: A path without the trailing slash

- **WHEN** a client calls `GET /api/v1/daemon`
- **THEN** the daemon SHALL answer the same as for `GET /api/v1/daemon/`

### Requirement: Fields follow one naming rule

Field names SHALL be camelCase. A boolean SHALL start with `is`. A time SHALL be milliseconds since the epoch, in a field that
ends with `At`. An item that the API gives out with a `url` SHALL answer `GET` at that `url`.

#### Scenario: A compaction item

- **WHEN** a client reads `GET /api/v1/compactions/{id}/`
- **THEN** the answer SHALL carry `id`, `url`, `createdAt` and `updatedAt` as milliseconds, and no snake_case field

### Requirement: Lists are objects that can grow

Every list SHALL answer an object with the items in `results`, never a bare array. A list SHALL answer every item until it
takes `page`. When a list gains paging, it SHALL add `page` and `page_size` to its query and `count`, `next` and `previous`
next to `results`, and a call without `page` SHALL keep its old answer.

#### Scenario: A list today

- **WHEN** a client calls `GET /api/v1/hosts/`
- **THEN** the daemon SHALL answer `{"results": [...]}` with both hosts

### Requirement: Every endpoint has a client

Each `/api/v1/` endpoint SHALL name in the contract the CLI command, popup or mod call that uses it. An endpoint SHALL be
added only for such a client, and only with a daemon command behind it.

#### Scenario: A list that no client reads

- **WHEN** a change proposes `GET /api/v1/tabs/{tab}/lanes/` and no client reads it
- **THEN** the change SHALL NOT add the endpoint

### Requirement: Every request passes one middleware chain

Every request on either listener SHALL pass these steps in this order: request id, access log, listener guard, path, body,
idempotency, handler, error mapper. The access log SHALL NOT record a body or a token. Every answer SHALL carry
`X-Request-Id`. The daemon SHALL make one when the client sends none.

#### Scenario: A failure is traced

- **WHEN** a handler throws an error that is not a refusal
- **THEN** the daemon SHALL answer `500` with `code` `500001` and an `X-Request-Id`, and SHALL log the error with that id

### Requirement: Accepted work is a resource that settles

A request that starts work the daemon finishes later SHALL answer `202`. A compaction and a handoff SHALL answer with an id,
and each SHALL reach a terminal state. A daemon restart SHALL settle an unfinished one as `interrupted` through the ask ledger.
The daemon SHALL NOT remove accepted work before it reaches a terminal state that a client can read.

#### Scenario: A compaction start that reaches two lanes

- **WHEN** the target setting is `all` and a client sends `POST /api/v1/compactions/` with no `pane` for a tab with two lanes
- **THEN** the daemon SHALL answer `202` with two compactions in `results`

#### Scenario: A restart during a compaction

- **WHEN** the daemon restarts while a compaction it accepted is running
- **THEN** `GET /api/v1/compactions/{id}/` on the new daemon SHALL answer the state `interrupted`

### Requirement: A client waits on a resource, not on the store

`GET /api/v1/handoffs/{id}/` SHALL answer the current state. With `wait=<s>` it SHALL answer as soon as the state changes, or
when the wait (at most 28 s) runs out.

#### Scenario: A handoff from the CLI

- **WHEN** `tab-recap handoff --from p1 --to p2` runs
- **THEN** the CLI SHALL send `POST /api/v1/handoffs/`, then wait on `GET /api/v1/handoffs/{id}/?wait=` until the state is
  `answered` or its deadline passes, and SHALL NOT read the store

### Requirement: Retried starts do nothing twice

`POST` requests that start a compaction, a handoff or a need reply SHALL accept an `Idempotency-Key` header. A repeat of a key
within 10 minutes SHALL get the first response and SHALL start nothing.

#### Scenario: A reply retried after a timeout

- **WHEN** the mod sends the same need reply twice with the same `Idempotency-Key`
- **THEN** the text SHALL be typed into the lane once, and both requests SHALL get the same answer

### Requirement: One event stream, resumable by sequence

The daemon SHALL hold one event bus for its whole life. `GET /api/v1/events/?since=<seq>&wait=<s>` SHALL answer
`{results, seq, epoch, isReset}`, each event in `results` `{seq, topic, tab, at}` naming what changed without its data. The
topics SHALL include `index`, `tab`, `notice`, `settings`, `hosts` and `daemon`. A new `epoch` or `isReset: true` SHALL mean
the client reloads what it shows.

#### Scenario: Settings saved in the popup

- **WHEN** the setup popup saves the language
- **THEN** a waiting `GET /api/v1/events/` SHALL answer an event with topic `settings`

#### Scenario: A desktop reconnect

- **WHEN** the desktop host disconnects and connects again while the daemon runs
- **THEN** the `epoch`, the TCP port and the token SHALL stay the same

#### Scenario: A new daemon replaces the old daemon

- **WHEN** a client resumes with a `since` from a previous daemon
- **THEN** the answer SHALL carry the new `epoch`, and the client SHALL reload

### Requirement: The CLI is a thin client

A CLI command backed by the API SHALL import only the shared route table and client. It SHALL NOT open the store. It SHALL
print the `text` the daemon answers. Every command word SHALL be declared as API-backed
or as local, and a check at compile time SHALL enforce this.

#### Scenario: The set of local commands

- **WHEN** a command word is declared local
- **THEN** it SHALL be in exactly one of two groups. The first group is `ensure`, `startup`, `rollback`, `hooks`, `mcp`, `pane`,
  `eval`, `autocompact` and the offline developer tools. The second group is the down-daemon branches of `start`, `stop`,
  `toggle`, `status`, `backend` and `settings`

#### Scenario: Refresh from the CLI

- **WHEN** `tab-recap refresh` runs in a tab with a daemon running
- **THEN** it SHALL send `POST /api/v1/tabs/{tab}/_/refresh/` over the API socket and SHALL NOT import the store adapters

### Requirement: A stop that the API causes is an asked stop

When the daemon stops because of an API call (a host switched off, a restart, a self-roll), it SHALL first write
`daemon.stopping` with its own pid, and it SHALL exit with code `0`. A service manager that restarts the daemon on failure
SHALL then not start a second daemon.

#### Scenario: A restart under the systemd user service

- **WHEN** a client sends `POST /api/v1/daemon/_/restart/` to a daemon that runs as a systemd user service with
  `Restart=on-failure`
- **THEN** the daemon SHALL answer `202`, write `daemon.stopping` with its own pid, and exit `0`, and only the successor's
  `ensure` SHALL start the next daemon

### Requirement: The tab document names the machine of a remote lane

`GET /api/v1/tabs/{tab}/` SHALL answer the tab document that the daemon publishes, with the lanes that run on other
machines merged in. A lane from another machine SHALL have `machine`, the machine's name. A local lane SHALL have no
`machine` field, as the published document has none. No daemon SHALL call the API of a daemon on another machine.

#### Scenario: A tab with a lane on another machine

- **WHEN** a tab has a local lane and a lane whose pane id is `<machine>/<terminal>`
- **THEN** `GET /api/v1/tabs/{tab}/` SHALL list both lanes, the local lane without `machine` and the other lane with `machine`
  set to that machine's name

### Requirement: An older daemon is met with a fallback, then a restart

Take three conditions: a route answers `404 not-found`, `features` lacks its group, or `health.plugin` is older than the
client's code. When any one is true, the client SHALL act as follows. For one release after the thin CLI ships, it SHALL run
the command's previous path. After that release, it SHALL say that the daemon must restart, and `ensure` SHALL replace the
daemon.

#### Scenario: A new CLI and an old daemon during a self-roll

- **WHEN** a new CLI asks `POST /api/v1/tabs/{tab}/_/toggle-column/` of a daemon that does not serve it
- **THEN** the CLI SHALL fall back to its previous path and the column SHALL toggle

### Requirement: Ensure reports a start only when the daemon answers

`ensure`, `startup` and `start` SHALL first ask `GET /api/v1/health/` and `GET /api/v1/hosts/`. When they spawn or replace a daemon, they
SHALL wait until `GET /api/v1/health/` answers, for at most 11 seconds, before they report the daemon started.

#### Scenario: A cold start

- **WHEN** `tab-recap startup` runs with no daemon
- **THEN** it SHALL start one and exit `0` only after `GET /api/v1/health/` answers on the API socket
