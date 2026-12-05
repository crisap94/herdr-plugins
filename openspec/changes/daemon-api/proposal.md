# Proposal: one daemon API for everything tab-recap does

## Why

Today tab-recap's logic runs in many processes. The daemon runs it, and so does every CLI command, the settings popup, the
compaction popup and parts of the herdr-app mod's fallbacks. They reach the daemon in four different ways:

- they open the SQLite store and insert a row in the `request` table, which the daemon takes on its next one-second tick;
- they write `config.env` themselves;
- they read the store, the pidfiles and the published files directly;
- the mod calls the **Desktop API** (loopback HTTP with a bearer token).

The result is several writers of one store, a one-second polling delay on every request, settings logic written twice, a CLI
that loads the whole tree (about 190 ms of Bun) to insert one row, and hidden coupling between queues. The 3.14.1 fix is the
latest example: the window's curate request went through the request table and waited behind a recap that pacing had deferred
because the lane was hidden.

The owner asked for one API for everything the CLI does, so every client calls the daemon instead of running its code.

## What changes

This change is a design. It writes no code. It proposes:

- **One API, served by the daemon only.** The daemon becomes the only process that runs tab-recap's logic and the only writer
  of its store and `config.env`. Every CLI command, plugin action and event, popup pane, the herdr-app mod and the agent hooks
  become thin clients.
- **One resource model under `/v1`:** the daemon and its recap hosts, tabs, lanes, needs, compactions, handoffs, curations,
  settings and one event stream, with one JSON error shape, idempotency keys for writes, and a clear split between synchronous
  calls, accepted jobs (`202` with a job resource) and streams.
- **Two listeners, one router:** a unix socket for local tools (CLI, panes, hooks; no token, the socket's file mode is the
  guard) and the existing loopback TCP listener with bearer token and `api.json` discovery for the herdr-app mod, which can only
  `fetch` HTTP.
- **A command layer inside the daemon.** API handlers, view-pane intents and the daemon's own timers call the same typed
  commands. The `request` table and its polling go away, and so does every in-process detour through it.
- **A thin CLI entry** that decides the command before it imports the tree and talks to the socket, with the commands that
  must run without a daemon kept local and named.
- **A migration in small merge requests,** each shippable alone, with old and new clients working side by side, and tests that
  follow the house rule: in-process end-to-end tests over the public API with fakes.
- A new capability spec, `tab-recap/daemon-api`, holding the contract.
- New nouns for `tab-recap/CONTEXT.md`, added with the first implementing merge request: **Daemon API** (the **Desktop API**
  becomes its TCP listener), **API socket**, **Daemon command** and **Local command**. Accepted work is named after what it is
  (a compaction, a handoff), never "job", because **Job** already means a model call.

The inventory of every command, action, event, pane, mod call and hook, with the call that replaces it, is in `design.md`.

## Out of scope

- Implementing anything. Each migration step in `tasks.md` is its own merge request with its own changelog label.
- Changing what any command does for the operator: same words, same exit codes, same effects.
- The view protocol's frame format and the hooks contract owned by `@stateforge-labs/harness-hooks`. This change only decides
  where they are served and that they dispatch into the same command layer.
- Remote access. Both listeners stay local to the machine and the user.
- The offline developer tools (`eval`, `replay`, the `autocompact-*` reports, the protocol checks). They work on recorded data
  and keep their read-only store access.
- The settings routes themselves: `GET` and `PUT /v1/settings` are decided on `track/SW-settings-api` and included here as is.

## Changelog label

`changelog::internal`. This merge request adds documents only. Each implementing merge request carries its own label;
the ones that make the CLI faster or remove the polling delay are `changelog::changed`.
