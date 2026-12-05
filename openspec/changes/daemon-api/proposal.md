# Proposal: one daemon API for everything tab-recap does

## Why

Today tab-recap's logic runs in many processes. The daemon runs it. So does every CLI command, the settings popup, the
compaction popup and parts of the herdr-app mod's fallbacks. They reach the daemon in four different ways:

- They open the SQLite store and insert a row in the `request` table. The daemon takes the row on its next one-second tick.
- They write `config.env` themselves.
- They read the store, the pidfiles and the published files directly.
- The mod calls the **Desktop API** (loopback HTTP with a bearer token).

The result is several writers of one store and a one-second polling delay on every request. Settings logic is written twice.
The CLI loads the whole tree (about 190 ms of Bun) to insert one row. Queues are coupled in hidden ways. The 3.14.1 fix is the
latest example. The window's curate request went through the request table. It then waited behind a recap that pacing had
deferred because the lane was hidden.

The owner asked for one API for everything the CLI does. Then every client calls the daemon instead of running its code.

## What changes

This change is a design. It writes no code. It proposes:

- **One API, served by the daemon only.** The daemon becomes the only process that runs tab-recap's logic. It also becomes
  the only writer of its store and `config.env`. Every CLI command, plugin action and event, popup pane, the herdr-app mod
  and the agent hooks become thin clients.
- **One resource model under `/api/v1/`:** the daemon and its recap hosts, tabs, lanes, needs, compactions, handoffs,
  curations, settings and one event stream. Its conventions follow the Ubidots REST API. It has one path pattern, one list
  envelope with paging and filters, one JSON error shape, one middleware chain and idempotency keys for writes. It clearly
  separates three
  kinds of call: synchronous calls, accepted jobs (`202` with a job resource) and streams.
- **Two listeners, one router.** The first is a unix socket for local tools (CLI, panes, hooks). It has no token, and the
  socket's file mode is the guard. The second is the existing loopback TCP listener with its token (now in `X-Auth-Token`) and `api.json`
  discovery. The herdr-app mod uses it because the mod can only `fetch` HTTP.
- **A command layer inside the daemon.** API handlers, view-pane intents and the daemon's own timers call the same typed
  commands. The `request` table and its polling go away. So does every in-process detour through it.
- **A thin CLI entry.** It decides the command before it imports the tree, then talks to the socket. The commands that must
  run without a daemon stay local and have names.
- **A migration in small merge requests.** Each merge request can ship alone. Old and new clients work side by side. The
  tests follow the house rule: in-process end-to-end tests over the public API with fakes.
- A new capability spec, `tab-recap/daemon-api`, holding the contract.
- The API as TypeSpec: `api/main.tsp`. `api/openapi.yaml` is generated from it with `@typespec/openapi3` 1.18.0 (`tsp compile main.tsp`). The TypeSpec tools stay out of the repository dependencies.
- New nouns for `tab-recap/CONTEXT.md`. They are added with the first implementing merge request: **Daemon API** (the
  **Desktop API** becomes its TCP listener), **API socket**, **Daemon command** and **Local command**. Accepted work gets the
  name of what it is (a compaction, a handoff), never "job". The reason is that **Job** already means a model call.

The inventory of every command, action, event, pane, mod call and hook, with the call that replaces it, is in `design.md`.

## Out of scope

- Implementing anything. Each migration step in `tasks.md` is its own merge request with its own changelog label.
- Changing what any command does for the operator: same words, same exit codes, same effects.
- The view protocol's frame format and the hooks contract owned by `@stateforge-labs/harness-hooks`. This change only decides
  where the daemon serves them. It also decides that they dispatch into the same command layer.
- Remote access. Both listeners stay local to the machine and the user.
- The offline developer tools (`eval`, `replay`, the `autocompact-*` reports, the protocol checks). They work on recorded data
  and keep their read-only store access.
- The settings routes themselves. `GET /api/v1/settings/` and `POST /api/v1/settings/_/save/` are decided on `track/SW-settings-api`. This change includes
  them as is.

## Changelog label

`changelog::internal`. This merge request adds documents only. Each implementing merge request carries its own label.
The merge requests that make the CLI faster or remove the polling delay are `changelog::changed`.
