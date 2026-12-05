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
- **THEN** the command SHALL send `PUT /v1/settings` and SHALL NOT open `config.env` itself

#### Scenario: Saving a setting with no daemon

- **WHEN** the same command runs and no daemon answers
- **THEN** the command SHALL save through the local settings module and print the same JSON

### Requirement: One command layer serves every caller

Each action the daemon performs for a client SHALL be one daemon command. The actions are:

- refresh a tab
- hide or show a column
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

- **WHEN** a column pane sends the `refresh` intent, and separately a client sends `POST /v1/tabs/{tab}/refresh`
- **THEN** both SHALL reach the same `refresh` command, and neither SHALL wait for a timer tick

#### Scenario: Curating when the expanded view opens

- **WHEN** the expanded view of a tab is read and its story is stale
- **THEN** the daemon SHALL call the `curate` command directly. A wait for a recap run SHALL show as the stage
  `waiting-for-run` instead of waiting unseen behind a deferred run

### Requirement: Two listeners serve one router

The daemon SHALL serve the same routes on two listeners. The first is a unix socket at `<state>/api/api.sock` (mode `0600`,
in a `0700` folder, no token). The second is a loopback TCP listener (bearer token, `Host` check, discovery in `api.json`).
`GET /v1/health` SHALL need no token on
either listener and SHALL answer no secret. When the socket path is longer than the platform allows, the daemon SHALL serve TCP
only, and `api.json` SHALL say so.

#### Scenario: The CLI on the socket

- **WHEN** the CLI calls `GET /v1/daemon` over the API socket with no `Authorization` header
- **THEN** the daemon SHALL answer `200`

#### Scenario: A TCP call without the token

- **WHEN** a client calls `GET /v1/index` over TCP without the bearer token
- **THEN** the daemon SHALL answer `401` with `{"error":"unauthorized"}`

### Requirement: Routes are versioned and only grow inside a version

Every route SHALL live under `/v1`. Inside `/v1` a change SHALL only add a route, an optional field or an error code.
`GET /v1/health` SHALL answer `version` (the API version), `plugin` (the code version the daemon started with), `pid`,
`startedAt`, `seq` and `features` (the route groups it serves).

#### Scenario: A client checks a feature

- **WHEN** a client needs the handoff routes and `features` does not list `handoffs`
- **THEN** the client SHALL treat the daemon as older and take its fallback

### Requirement: The API names no harness

No `/v1` route, field name or error code SHALL name a harness or an agent kind. Lanes SHALL be addressed by tab and pane, and
a kind or harness SHALL appear only as a field value. When a lane's kind cannot do what a route asks, the daemon SHALL answer
`409` with `{"error":"unsupported"}` and the registry capability's reason as `detail`. Harness-specific hook payloads SHALL be
taken only by the hooks endpoint, never by a `/v1` route.

#### Scenario: Compacting a lane whose kind is not compactable

- **WHEN** a client sends `POST /v1/tabs/{tab}/compactions` for a lane whose registered kind is not compactable
- **THEN** the daemon SHALL answer `409` with `{"error":"unsupported"}` and SHALL NOT type into the lane

#### Scenario: A kind the operator added

- **WHEN** a client sends `POST /v1/tabs/{tab}/refresh` for a tab whose only lane is a kind added with
  `TAB_RECAP_SCREEN_AGENTS`
- **THEN** the daemon SHALL accept it through the same route as for any other kind

### Requirement: Errors have one shape

Every error response SHALL be a JSON object `{"error": <code>}` with an optional `detail` for people, and a status that fits the
code. Clients SHALL branch on `error` only.

#### Scenario: An unknown route

- **WHEN** a client calls a path the daemon does not serve
- **THEN** the daemon SHALL answer `404` with `{"error":"not-found"}`

### Requirement: Accepted work is a resource that settles

A request that starts work the daemon finishes later SHALL answer `202`. A compaction and a handoff SHALL answer with an id,
and each SHALL reach a terminal state. A daemon restart SHALL settle an unfinished one as `interrupted` through the ask ledger.

#### Scenario: A restart during a compaction

- **WHEN** the daemon restarts while a compaction it accepted is running
- **THEN** `GET /v1/compactions/{id}` on the new daemon SHALL answer the state `interrupted`

### Requirement: A client waits on a resource, not on the store

`GET /v1/compactions/{id}` and `GET /v1/handoffs/{id}` SHALL answer the current state. With `wait=<s>` they SHALL answer as soon
as the state changes, or when the wait (at most 28 s) runs out.

#### Scenario: A handoff from the CLI

- **WHEN** `tab-recap handoff --from p1 --to p2` runs
- **THEN** the CLI SHALL send `POST /v1/handoffs`, then wait on `GET /v1/handoffs/{id}?wait=` until the state is `answered` or
  its deadline passes, and SHALL NOT read the store

### Requirement: Retried starts do nothing twice

`POST` requests that start a compaction, a handoff or a need reply SHALL accept an `Idempotency-Key` header. A repeat of a key
within 10 minutes SHALL get the first response and SHALL start nothing.

#### Scenario: A reply retried after a timeout

- **WHEN** the mod sends the same need reply twice with the same `Idempotency-Key`
- **THEN** the text SHALL be typed into the lane once, and both requests SHALL get the same answer

### Requirement: One event stream, resumable by sequence

`GET /v1/events?since=<seq>&wait=<s>` SHALL answer `{seq, epoch, reset, events}`, each event `{seq, topic, tab, id, at}` naming
what changed without its data. The topics SHALL include `index`, `tab`, `compaction`, `handoff`, `settings`, `hosts` and
`daemon`, and an optional `topics` parameter SHALL filter them. A new `epoch` or `reset: true` SHALL mean the client reloads
what it shows.

#### Scenario: A compaction's stage changes

- **WHEN** a compaction moves from `queued` to `briefing`
- **THEN** a waiting `GET /v1/events?topics=compaction` SHALL answer an event with topic `compaction` and the compaction's id

#### Scenario: A new daemon replaces the old daemon

- **WHEN** a client resumes with a `since` from a previous daemon
- **THEN** the answer SHALL carry the new `epoch`, and the client SHALL reload

### Requirement: The CLI is a thin client

A CLI command backed by the API SHALL import only the shared route table and client. It SHALL NOT open the store. It SHALL
print the `text` the daemon answers. Every command word SHALL be declared as API-backed
or as local, and a check at compile time SHALL enforce this.

#### Scenario: The set of local commands

- **WHEN** a command word is declared local
- **THEN** it SHALL be in exactly one of two groups. The first group is `ensure`, `startup`, `rollback`, `hooks`, `pane`,
  `eval`, `autocompact` and the offline developer tools. The second group is the down-daemon branches of `start`, `stop`,
  `toggle`, `status`, `backend` and `settings`

#### Scenario: Refresh from the CLI

- **WHEN** `tab-recap refresh` runs in a tab with a daemon running
- **THEN** it SHALL send `POST /v1/tabs/{tab}/refresh` over the API socket and SHALL NOT import the store adapters

### Requirement: An older daemon is met with a fallback, then a restart

Take three conditions: a route answers `404 not-found`, `features` lacks its group, or `health.plugin` is older than the
client's code. When any one is true, the client SHALL act as follows. For one release after the thin CLI ships, it SHALL run
the command's previous path. After that release, it SHALL say that the daemon must restart, and `ensure` SHALL replace the
daemon.

#### Scenario: A new CLI and an old daemon during a self-roll

- **WHEN** a new CLI asks `POST /v1/tabs/{tab}/column/toggle` of a daemon that does not serve it
- **THEN** the CLI SHALL fall back to its previous path and the column SHALL toggle

### Requirement: Ensure reports a start only when the daemon answers

`ensure`, `startup` and `start` SHALL first ask `GET /v1/health` and `GET /v1/hosts`. When they spawn or replace a daemon, they
SHALL wait until `GET /v1/health` answers, for at most 11 seconds, before they report the daemon started.

#### Scenario: A cold start

- **WHEN** `tab-recap startup` runs with no daemon
- **THEN** it SHALL start one and exit `0` only after `GET /v1/health` answers on the API socket
