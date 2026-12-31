# Proposal: an engine service, and a memory that feeds itself with facts

## Why

Today tab-recap's ledger lives in one SQLite file on one machine, and the model jobs run local CLIs (`claude`, `codex`). That has
three limits:

- **One machine, one user.** A fact that one agent learned in one repo stays in that machine's ledger. Another machine, another
  agent or a teammate never sees it.
- **The model jobs need an operator login.** A pod has no `claude` binary and no subscription (blocker B1 in `design.md`).
- **The ledger holds long-lived knowledge, but nothing recalls it.** A decision with its `why`, a rule, a finished piece of
  work and an answered question are all worth keeping across sessions. Today they are shown for that session only.

The owner's goal, in their words: extract the engine and put it in a service. The edge sends the session to the backend and
gets back everything it needs to show. Users sign in with Authentik. The main idea is a collection of facts for Hindsight, a
memory engine that feeds itself with them.

## What changes

This change is a design. It writes no code. It proposes:

- **Three tiers.** The **edge** is today's daemon, one per machine. The **engine** is a new service on Kubernetes that holds the
  ledger, runs the model jobs and reviews proposals. **Memory** is Hindsight plus a model gateway (design D1).
- **One async port, `EnginePort`, with two adapters.** `in-process` is today's `session-ledger` engine on SQLite. `remote` is
  HTTP to the engine service. The setting `engine` is `local` (default) or `remote`. Local mode and offline work stay (D1, D3).
- **The engine is keyed by session, and the edge owns the transcript cursor.** The edge reads the transcript, redacts it and
  pushes a chunk. The engine stores no file path. There is no chunk outbox: the edge resumes from the engine's cursor (D2).
- **A plain endpoint backend for the model jobs.** A new `endpoint` backend speaks OpenAI-compatible and Anthropic protocols
  with `fetch`. The CLI backends stay for local mode (D4).
- **Sign-in with Authentik.** Device flow for the daemon, JWT check in the engine, banks by group. No shared secret on a
  laptop (D5).
- **Accepted facts become memories.** One Hindsight document per fact, in a personal bank and, by an admin's project map, a
  project bank. Closing a fact as wrong or superseded deletes its memory. A memory outbox makes the publish retry-safe (D6).
- **Recall for agents and for the engine, with a loop guard.** New tools `memory_recall` and `memory_reflect`. A recalled
  memory is never evidence for a new fact (D7).
- **Deployment as one image with three roles** (`api`, `jobs`, `publisher`), Postgres, Hindsight, Authentik and a model gateway
  (D8).
- **The edge gets a read cache**, keyed by the signed-in user, so the column, the hook feed and the restore text keep working when
  the engine is slow or away (D9).
- **The engine API as a second contract.** `api/main.tsp` holds the TypeSpec. `c4/` holds the diagrams (D11).
- **A build order in which each step ships alone**, and the first memory test needs no cluster. A step before the service moves
  the engine's adapters into packages the image can import (D12).
- A new capability spec, `memory-engine`, holding the requirements.

## Relation to `daemon-api`

`daemon-api` stays the **local** API: the daemon's own listeners, its conventions, its errors and all its routes. This change
does not replace it and does not wait for its migration to end (D12 step 1 finishes it first).

This change **grows** `daemon-api` by decision D10, and only a little:

- three routes: `GET /api/v1/account/`, `POST /api/v1/account/_/login/`, `DELETE /api/v1/account/`;
- the settings `engine`, `engineUrl`, `memory`, `redactPatterns`, and the `endpoint` backend with `endpointUrl`,
  `endpointProtocol`, `endpointKeyEnv`;
- the health features `account`, `engine-remote` and `memory`, the event topics `account` and `engine`;
- the error `503004 engine-unreachable`.

The engine API (D11) copies the conventions of `daemon-api` (`/api/v1/`, trailing slash, camelCase, the error shape,
`Idempotency-Key`, lists as `{results}`), so one client habit covers both.

## Impact

| Area | Effect |
| --- | --- |
| `packages/session-ledger` | `Records`, `FactStore`, `Stories`, `Engine.history` and `Engine.compacted` become async. `source.transcripts` becomes `Engine.ingest`. Events become a subscription. No behaviour change in local mode |
| `packages/session-ledger-postgres` (new) | A Postgres adapter and a squashed baseline, run against the same conformance test as SQLite |
| Packages for the job adapters, prompts, proposal review, the `endpoint` backend and the engine repositories | Moved out of `tab-recap/src/adapters/` so the engine image can import them (D8, D12 step 5) |
| `tab-recap/` | An `EnginePort` client, a read cache and resume state, the redaction step, the memory tools, the account commands |
| `daemon-api` | Three routes, seven settings, three features, two topics, one error word (D10) |
| New service `recap-engine` | One image, three roles, Helm manifests |
| Cluster | Postgres (CloudNativePG), Hindsight, Authentik, LiteLLM |
| Privacy | Data leaves the machine when `engine` is `remote` (redacted chunks) **or** `memory` is `on` (redacted accepted facts go to Hindsight and on to its model provider). Never raw transcript files (O2) |

## Out of scope

- Implementing anything. Each build step in `tasks.md` is its own merge request with its own changelog label.
- Moving anything that needs herdr, local transcripts, the local sockets or typing into a lane. That stays at the edge.
- Hindsight as the ledger. The ledger stays the source of truth, and Hindsight holds a derived copy.
- Exposing Hindsight's own MCP server. It has no OIDC and one shared key (research H4, H5).
- A link from one machine's daemon to another's. Each machine runs one edge.

## Changelog label

`changelog::internal`. This merge request adds documents only. Each implementing merge request carries its own label. The
steps that add a user-visible command (`login`, `logout`, `whoami`, the memory tools) are `changelog::added`.
