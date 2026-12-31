# Design: an engine service, and a memory that feeds itself with facts

## Context

Paths are under `tab-recap/` unless they start with `packages/`. Every row was originally checked on `main` at 7b9f4d8b
(release 3.20.3) and re-baselined against `main` at `5ff40533` (release 3.22.3) for drift in `sessionShare`, `db/merge/`,
`SHARED.columnCache`, `hc:` pseudo-tabs, `compaction-briefing.ts`, `opencode/parts.ts`, `engineOver`, and Antigravity parity.
Migrations 024 and 025, the agent tools, the change feed, `db/merge/` (`v3.21.0`), and the desktop recap column modules exist on
`main`. The code map is in `seams.md`, and the facts about Hindsight 1.3.2 and Authentik 2026.11.0 are in `research.md`
(H1-H7, A1-A6). This design cites both and does not re-derive them.

The contract of the engine API is `api/main.tsp`. The diagrams are in `c4/`. Both are in this change folder. The local API is
`openspec/changes/daemon-api/`: it stays as it is, and decision D10 grows it a little.

| Fact | Where |
| --- | --- |
| The engine is already a package. `session-ledger` holds the recap job, the extract pipeline, the ops fold, the gates, the curator facade and the autocompact safe-point watch. It imports no adapter, no `fs`, no SQLite (only `node:util`) | `packages/session-ledger/src/recap/application/xml.ts:1` |
| The engine facade is the nearest thing to an edge-to-engine API: `follow`, `unfollow`, `followedBy`, `turnEnded`, `sessionStarted`, `refresh`, `flush`, `flushAll`, `curate`, `compacted`, `history`, and the event plug `on` | `packages/session-ledger/src/contract/engine.ts:91,104-116` |
| Five plug groups: `source`, `store`, `models`, `environment`, `settings`. `wireEngine` also passes the plugs `restore`, `curate`, `afterRun` and `on` | `contract/engine.ts:85-92`; `src/daemon/engine-wire.ts:103-108` |
| The engine pulls from the edge: `RecapJob.read` calls `readerFor(...).locate/read` itself | `recap/application/recap-job.ts:159-175` |
| The read budget is 768 KiB split by sessions. The writer sees at most 60 000 characters of transcript | `recap-job.ts:59,170-172`; `writer-context.ts:19` |
| A run records the new cursor, and `more: true` queues another run. Cursor advance is stateful on both sides. One `slot.flight` per scope keeps two runs of a scope apart | `recap-job.ts:122-124,127,249` |
| Every store port is synchronous. `writeTransaction` takes a sync callback | `contract/records.ts:114-128`; `packages/session-ledger-sqlite/src/connection.ts:28` |
| The model jobs go through `HarnessPort.run`, built by `MAKERS` over `@stateforge-labs/harness-adapters` runtimes and a `custom` command | `src/ports/harness.ts:53`; `src/daemon/harness-makers.ts:22-27`; `src/adapters/harness/library.ts` |
| Session scopes (`ss:<agent>:<session>`) require both `sessionScopes === 'on'` and `sessionShare === 'on'`, and the fact table is keyed `(scope, task)`. `view` scopes (tab-keyed) are the fallback | `src/daemon/engine-wire.ts:73-74`; `src/adapters/db/scoped-reads.ts:150`; `src/ports/session-scopes.ts:8,97-100`; `src/engine/scoped-recaps.ts:17-21,27-40` |
| Legacy facade plug nuance: `engineOver` passes `source.transcripts` and `store.ledger` (via `keptOver(plugs.store)`) to `createLegacyEngine`, not `source.sessions` / `store.facts` | `packages/session-ledger/src/facade/create-engine.ts:120-128`; `src/daemon/engine-wire.ts:86-90` |
| `Engine.curate` signature must be coordinated with `daemon-api` MR 2 | `packages/session-ledger/src/contract/engine.ts` |
| `proposal` carries `scope`, `view`, `pane`, `session`, with a foreign key from `scope` to `tab(id)` | `src/adapters/db/schema/024-proposals.ts` |
| The ops fold `apply` is pure over facts. The caller `run-fold.ts` reads and writes around it | `packages/session-ledger/src/recap/domain/ops.ts:127`; `run-fold.ts` |
| Settings are read per call by `loadSettings()`. Visibility reads the board and the view panes. `keepInput` is a settings plug and is in no snapshot | `src/daemon/engine-wire.ts:39-45,93-102` (`keepInput` at 95) |
| The one place the engine is built | `src/daemon/engine-wire.ts:84` (`wireEngine`) |
| Hook answers read the ledger inside a fail-open deadline. The daemon's layer has 1.5 s (`layerMs`), the shim 5 s (`shimMs`). A cache read must fit 1.5 s | `src/adapters/hooks/feed-facts.ts:41-84`; `wire/hooks/contract.ts:28-30`; `endpoint.ts:100` |
| The hook feed reads open facts, `recentlyClosed` and `allOf`. The agent tools read `factsOf` and `factOf` | `feed-facts.ts:41,83-84`; `src/recap/application/agent-tools.ts:93,98` |
| The agent tools hold a proposal request for up to 45 s | `src/adapters/hooks/agent-route.ts`; `src/recap/application/agent-tools.ts:93-98`; `AGENT_LIMITS.verdictWaitMs` (`wire/agent/contract.ts:45`) |
| A daemon start with the agent tools on drops every pending proposal | `src/daemon/proposals.ts:49` |
| Today one process holds the debounce and pacing as `setTimeout` per scope | `recap-job.ts:122-124` |
| The review reads recent turns from the local transcript | `src/daemon/proposals.ts:46` |
| The SQLite conformance test that a Postgres adapter must pass | `packages/session-ledger-sqlite/test/e2e/conformance.test.ts` |
| The job adapters and prompts, and the engine repositories, sit in `tab-recap/`, not in a package | `tab-recap/src/adapters/job/`, `tab-recap/src/adapters/db/` (`seams.md` Q1) |

## Goals and non-goals

**Goals.**

- **G1.** One **engine service** holds the ledger, runs the model jobs and reviews proposals for many machines and many users.
- **G2.** Accepted long-lived facts become **memories in Hindsight**. Agents and the engine recall them.
- **G3.** Users sign in once per machine with **Authentik**. No shared secret on a laptop. (Step 4 is a test step for one user and
  does hold a Hindsight API key in an env var: see D12.)
- **G4.** The **local mode stays.** A machine with no account runs the engine in-process on SQLite, as today. Offline keeps working.

**Non-goals.**

- Moving anything that needs herdr, local transcripts, the local sockets or typing into a lane. That is the edge.
- Hindsight as the ledger. The ledger stays the source of truth. Hindsight holds a derived copy.
- A second daemon per machine, and a link between daemons. The engine is a shared backend, not a peer.
- Exposing Hindsight's MCP server to agents.
- Team banks. Version 1 has personal and project banks only.

## Decisions

### D1. Three tiers, one async port

| Option | For | Against |
| --- | --- | --- |
| A. Keep one daemon, add Hindsight as a sink | Smallest change | Model jobs still need an operator login. One machine, one user. Nothing is shared |
| B. Move the whole daemon to a server | One process | Herdr, local transcripts, sockets and typing into lanes cannot move |
| **C. Edge + engine + memory, one `EnginePort` with two adapters** | Moves only what can move. Local mode stays as the first adapter | An async refactor first (D3) |
| D. Give the model-job pod an operator login | No new backend | No subscription in a pod. Fails B1 |

**Decision: C.**

| Tier | Runs where | Holds |
| --- | --- | --- |
| **Edge** (today's daemon, one per machine) | the operator's machine | herdr watch, transcript readers, `hooks.sock`, `view.sock`, `api.sock` and loopback TCP (`daemon-api`), typing into lanes (compaction, handoff), edge tables (tabs, columns, leases, closed lanes, feed cursors, transcript floors), a **read cache** of the engine's answers and the **resume state** (the engine's cursor per session), both keyed by the signed-in `sub` |
| **Engine** (new service, Kubernetes) | cluster | the ledger (facts, runs, proposals, stories, verdicts, autocompact rows) in Postgres, the entries of recent chunks (D2), the `project` table (D6), the job queue, the model jobs, proposal review, recap text, the memory outbox and the `memory_document` table (D6) |
| **Memory** (Hindsight and a model gateway) | cluster | memory banks, its own Postgres with pgvector, an LLM for its extraction |

The edge talks to the engine only through **`EnginePort`**, an async port with two adapters:

- `in-process`: the `session-ledger` engine on SQLite, today's behaviour.
- `remote`: HTTP to the engine service (D11).

The setting `engine` is `local` (default) or `remote`. This keeps "one tab-recap per machine": each machine still runs one
edge, and the engine is a shared backend.

### D2. The engine is keyed by session, and the edge owns the transcript cursor

Answers B2, B4, S1, S2, S3, S4 and S10.

| Option | For | Against |
| --- | --- | --- |
| A. The engine holds the file path and reads the transcript | Least change to `RecapJob` | Files are on the laptop. Fails B2 |
| B. Mount or sync the transcripts to the cluster | The job stays as it is | Raw transcripts leave the machine. Secrets go with them (O2) |
| **C. The edge reads, redacts and pushes a chunk with its cursor** | Only the redacted text leaves. The edge owns the cursor | The job's read becomes an `ingest` call. The edge needs a push loop |
| D. Keep tab keys and add a tenant | No new key | Tab and pane are edge identity. Fails B4 |

**Decision: C.**

- **Key:** `(tenant, agent kind, session id)`. Tenant is the Authentik `sub`. Machine, pane and tab are attributes, never keys.
  A session id is unique for a tenant, so a path with only the session id is not ambiguous.
- **`view` scopes go away for the remote engine** (`scoped-recaps.ts:17-21,27-40`). Session scopes are the only scopes, so
  `remote` needs both `sessionScopes` `on` **and** `sessionShare` `on` (`src/daemon/engine-wire.ts:73-74`, `src/adapters/db/scoped-reads.ts:150`). A lane with no session id gets no recap in remote mode (D9). `proposal.view` and
  `proposal.pane` move to the edge. The engine's own `scope` table replaces the foreign key to `tab(id)` (`seams.md` Q6, item 3).
- **The chunk.** The edge reads the transcript with its own readers, **redacts** it (the table below) and pushes a `Chunk` with
  `cursorBefore` and `cursorAfter`. The engine stores no file path. `SessionCursor.transcript` and the `transcript` rows stay at
  the edge.
- **One size rule.** The edge sends at most 256 KiB of redacted text per chunk and sets `isMore` when the transcript has more.
  One entry over that size is clipped by the edge and marked `[clipped]`. The engine refuses a chunk body over 1 MiB (`413002`).
  The engine alone trims what the writer sees to 60 000 characters (`writer-context.ts:19`).
- **At-least-once push.** `cursorBefore` is the engine's cursor: the engine takes the chunk. The engine's cursor is already
  `cursorAfter`: a repeat, answered `202` with `isRepeat`. Anything else (including a repeat of an older chunk) answers
  `409010 stale-cursor` and reports the engine's cursor, and the edge re-reads from there.
- **No chunk outbox.** The edge resumes from the engine's cursor (`GET /api/v1/sessions/{session}/`) and reads the local
  transcript again. When the transcript file is gone, the edge pushes a chunk with a `gap` note.
- **The engine keeps the entries of each session's chunks for 7 days** (engine config `chunkRetentionDays`). The review of a
  proposal and the judge read them: `ProposalAsk` carries no turns (`daemon/proposals.ts:46` reads them from the local
  transcript today). The engine resolves each `TurnRef` to a stored entry and reads its `kind`. The edge pushes the pending
  chunk before it posts a proposal, so the evidence is there. Nobody reads the entries through the API.
- **Floors.** The `transcript_floor` rows (S4) stay at the edge: the edge wraps its own registry and never sends the floor.
- **Context that the engine cannot know comes with each push:** the repository name, branch, forge web base (`workplaces`, the
  `repoOf` answer), the remote with its credentials removed, visibility `shown` or `hidden` (S2), language, **time zone** (S10)
  and a **settings snapshot** (S1: `language`, `writerView`, `pipeline`, `closeEvidence`, `debounce`, `pacing`, `keepInput`,
  and `isMemoryOn`). The engine reads no `config.env`. The `memory` setting is per machine, so it travels in the snapshot, and
  the engine writes no outbox row for a push whose snapshot says off (D6).
- **Session label.** The session's `title` comes on `POST /sessions/` and replaces the scope-book lookup of S3.
- **Visibility changes.** `POST /sessions/` may carry `visibility`. A repeat that changes it updates the engine, so the edge sends
  one when the operator opens or hides a tab, with no chunk (S19).

**Redaction (the rules).**

| Item | Rule |
| --- | --- |
| Pattern source | One list in `packages/session-ledger`, used by the edge and the engine: secret-shaped tokens (API keys of the known providers, bearer and basic headers, private key blocks, JWTs, `user:pass@` in URLs, long high-entropy strings), plus the operator's extra patterns from the setting `redactPatterns` |
| Mark | `[redacted:<rule>]` in place of the match. The rule name is the pattern's name |
| Fields | Every free-text field that leaves the machine: `ChunkEntry.text`, `ChunkNote.text`, `Chunk.title`, `lastPrompt`, `harnessRecap`, `SessionFollow.title`, `BriefAsk.tail` and `note`, `ProposalAsk.argument`, `text` and `why`, `RecallAsk.query`, `ReflectAsk.query` |
| `repo.remote` | Loses its credentials (`user:pass@` and any token in the query) before it is normalised and hashed |
| Facts | The same redaction runs on a fact's text, `why`, answer and links before its memory outbox row is written (D6). It matters most in local mode, where no chunk was redacted |
| Not sent | Raw transcript files. Environment values are not a rule: the daemon's environment is not the agent's |

### D3. Async ports first, then the split

Answers B3, S6, S8 and S9.

| Option | For | Against |
| --- | --- | --- |
| A. Keep sync ports and block on HTTP | No refactor | Cannot block the event loop on a network call. A Postgres driver is async |
| B. A sync facade over a second thread | No contract change | Hides latency. Adds a thread and a second event loop |
| **C. Make the ports `Promise`-returning, the SQLite adapter wraps its sync code** | One honest shape for both adapters. Behaviour-neutral in local mode | The largest compile-time change |

**Decision: C.**

- `Records`, `FactStore`, `Stories`, `Engine.history` and `Engine.compacted` return `Promise`.
- `run-fold.ts` changes to **read, fold (pure `apply`), then write**. `throwingLedger` and `foldedRun` stop reading inside a sync callback.
  The write checks `Recap.version` and runs the fold again on a mismatch (D8).
- `source.transcripts` (note: the legacy facade `engineOver` in `packages/session-ledger/src/facade/create-engine.ts:120-128`
  wires `source.transcripts` and `store.ledger`, not `source.sessions` / `store.facts`) becomes `Engine.ingest(scope, key, chunk)`.
  A local `SessionSource` shim at the edge keeps local mode reading files. The ports that the engine core names are `Engine.ingest`,
  `Engine.read`, `Engine.subscribe` and `MemoryPort`.
- Coordinate any `Engine.curate` signature change with `daemon-api` MR 2 so both contracts agree on its async shape.
- Events (`turn-recorded`, `accomplishment-established`, `recap-written`) become a **subscription** (S6: the `afterRun` and
  `republish` callbacks stop closing over the daemon).
- **One copy of the forbidden words** (S8) lives in `session-ledger`, and the engine keeps it. The settings snapshot carries
  `keepInput` and the other per-call settings, and no word list.
- The engine image carries only `session-ledger/src/i18n/` (S9). The edge keeps `tab-recap/src/i18n/`.

These are behaviour-neutral refactors in local mode and are the first build steps (D12).

### D4. The model jobs use a plain endpoint

Answers B1.

| Option | For | Against |
| --- | --- | --- |
| A. Run the CLI backends in the pod | No new code | No login, no subscription, no `claude` binary. Policy acknowledgement unanswered |
| B. A provider SDK per vendor | Rich features | A runtime package per vendor. Provider keys in the engine |
| **C. A new `endpoint` backend with `fetch`, two protocols, behind `MAKERS`** | No package. Covers vLLM, Ollama, LiteLLM and the Anthropic API | We own the structured-output mapping and the price table |
| D. Only the Anthropic API | Smallest | No local or open models |

**Decision: C.**

- `endpoint` sits beside the local CLI backends (`claude`, `codex`, `opencode`, `custom`, and future `antigravity`) in `MAKERS` (`harness-makers.ts:22-27`). It implements `HarnessPort`. Unlike `antigravity` (a local coding-agent harness whose transcripts the edge reads), `endpoint` is a stateless HTTP model-job runner used by the engine service and optional in local mode.
- Protocols: `openai` (chat or responses, OpenAI-compatible) and `anthropic` (Messages).
- A schema answer maps to structured output. Cost comes from usage tokens and a price table. A model with no price has cost `unknown`.
- The key comes from an env var that a setting names (`endpointKeyEnv`). It is never stored in `config.env`.
- In the cluster the engine and Hindsight point at one **model gateway** (LiteLLM, OpenAI-compatible) that holds the provider
  keys. The CLI backends stay for local mode.

### D5. Authentication and authorisation (Authentik)

| Option | For | Against |
| --- | --- | --- |
| A. A shared API key per machine | Simple | A secret on every laptop. No user identity |
| B. Hindsight's own auth | No engine check | One shared key, no OIDC (research H4). Cannot tell users apart |
| **C. Authentik OAuth2, JWT check in the engine** | A user identity and groups. Standard flows. No secret on a laptop | A signing key and a scope mapping to set up. Claims to probe (A3) |

**Decision: C.**

| Client | Flow | Token kept |
| --- | --- | --- |
| Edge daemon and CLI | OAuth2 device code (`POST /application/o/device/`, poll `/application/o/token/`), scopes `openid profile offline_access recap` (A1) | refresh token at `<state>/auth/token.json`, mode 0600, written only by the daemon |
| herdr-app mod, web UI (later) | authorisation code with PKCE (A2) | in the app |
| Engine to Hindsight | Hindsight's single API key (`ApiKeyTenantExtension`, H4) | a Kubernetes Secret. Never leaves the cluster |
| Ops jobs | client credentials, service account (A2) | a Secret |

- The engine validates **RS256** JWTs against `/application/o/<slug>/jwks/` (a cached key set, not a call per request). A signing
  key MUST be set on the provider. Without it the tokens are HS256 and there are no public keys (A3).
- `sub` is the tenant. `groups` map to project banks (D6). The claims are not confirmed (A3: the claims of the access token are
  "not listed"): that `sub` is a stable id (its mode and its characters), that `aud` is set, that a `recap` scope claim exists
  and that `groups` is in the access token are all UNCLEAR (O5). Probe 7.1 confirms them. For `groups` the fallback is that the
  engine reads userinfo and caches the answer. A rotated refresh token (A4) is probed too.
- **The mod and the web UI** have their own PKCE login only later. In version 1 they reach the engine through the edge, which adds
  the bearer token (`api/main.tsp:10-11`).
- **The CLI never holds the token.** `tab-recap login` asks the daemon (D10). The daemon runs the device flow and returns the
  user code and URL as `text`.
- **Agents never hold a token.** The memory tools reach the engine through the agent-tools relay on `hooks.sock`. The edge adds
  the bearer token. In local mode the tools call the in-process memory port and need no token (D6).
- **The admin group.** The engine config names a group (`adminGroup`). Only a token whose `groups` hold it may call the project
  and tenant routes (D11).
- Expired token: the engine answers `401002 token-expired`. The daemon refreshes once, then retries.
- **Token handling in the daemon:**
  - one refresh at a time, whatever the number of calls in flight (single flight);
  - a rotated refresh token is saved before the new access token is used (A4);
  - the device flow obeys `interval` and waits 5 s longer after `slow_down`;
  - a token that ends during a held `GET /api/v1/events/`: the engine ends the held call at `exp` with `401002`, and the edge
    refreshes and asks again;
  - when the refresh fails the account state is `expired`: the edge stops pushing, keeps its cache and its resume state, and
    resumes from the engine's cursor when a user signs in again;
  - **one tenant per cache.** The daemon's read cache, the resume state, and the desktop mod's `SHARED.columnCache`
    (`desktop/mods/tab-recap/column-cache.js`) are scoped to `sub`. A sign-in with another `sub` drops all three (M2). A sign-out
    with the same user later keeps them.

### D6. Facts to memories

| Option | For | Against |
| --- | --- | --- |
| A. Send every fact | Simple | `goal`, `now`, `next` and open `needs` are about this session. They would pollute recall |
| B. Send the whole recap as one document | One call per run | A wrong fact cannot be deleted alone. Replace rewrites everything |
| **C. Send accepted long-lived facts, one document per fact** | A precise delete and a retry-safe retain (H2) | More calls. A publisher and an outbox to run |
| D. Let Hindsight read the transcript | No ledger rules | Skips the gates and the proposal review. Hindsight becomes a second ledger |

**Decision: C.**

- **Only facts the ledger accepted.** Sections: `decisions` (with `why`), `rules`, `done`, `links`, and `needs` closed as
  `answered` (question and answer). Not `goal`, `now`, `next`, nor open `needs` (`seams.md` Q5).
- **What starts a publish (the triggers):** a fact born in a long-lived section by a writer run; a proposal of kind `add`
  accepted; a `need` closed as `answered`; a close for one of the four delete reasons (a delete); a change of an accepted fact's
  text (a retain again). `done` and `answered` closes keep the memory.
- **One Hindsight document per fact.** `document_id` is the fact id and `update_mode` is `replace` (H2). A retry does not duplicate.
  A text update with `replace` makes Hindsight process the document again: one LLM extraction per change. A cost to watch in 4.11.
- **Content:** the text, the `why`, the answer. `timestamp` is `firstAt`. **Tags** (recall filters only on tags, H3):
  `tenant:<sub>`, `repo:<normalised remote>`, `branch:<name>`, `kind:<section>`, `agent:<kind>`, `session:<id>`, `machine:<name>`.
  `metadata` is a string-to-string map (H3): it holds one key, `ref`, whose value is a JSON string `{fact, run, evidence}` of at
  most 2 KB (the evidence turn refs are a list, so they go inside the string).
- **Redaction.** The fact is redacted (D2) before its outbox row is written. In local mode with `memory` `on`, fact text leaves the
  machine with no chunk redaction before it, so this is the only gate.
- **Closing a fact.** `wrong`, `superseded`, `merged`, `rewritten`: `DELETE /banks/{bank}/documents/{fact id}`. A text update:
  retain again with the same id. `done` and `answered`: keep.
- **Memory outbox.** A row is written in the same transaction as the ledger change, and only when the push's snapshot has
  `isMemoryOn` and the engine has a Hindsight client. There is **one live row per `(fact, bank)`** and the newest intent wins: a
  delete replaces a queued retain. The publisher retains with `async: false`, so a retain ends before a later delete of the same
  document starts, and no `operation_id` is needed. Backoff is 2 s, doubling to 5 min. After 20 attempts the row is `failed`.
  Health and `Session.outbox` show the waiting rows and the failed rows. A new intent for the fact replaces a failed row. Two
  publishers claim rows with `FOR UPDATE SKIP LOCKED`, so one row has one publisher.
- **`memory_document (fact, bank, state, updatedAt)`.** The publisher writes it: the banks that hold a fact. A delete and a
  tenant deletion read it. Group membership changes between a retain and a delete, so the bank list is never computed again at
  delete time.
- **Banks:** `user-<sub>` (personal) and `project-<repo hash>` (shared). No team banks in version 1. A bank id is the
  prefix plus the key. `sub` is used as is when it matches `[A-Za-z0-9_-]{1,64}`, else `h` plus the first 32 hex characters of its
  SHA-256. The engine creates a bank before the first retain (idempotent, probed in 4.11).
- **The `project` table** `(id, remoteHash, group)` maps a repository to an Authentik group. An admin writes it with
  `POST /api/v1/projects/` and `DELETE /api/v1/projects/{id}/` (D11). A fact goes to a project bank only when a row exists for
  the hash of its remote **and** the token's `groups` hold the row's group. The client names the repository, so the row is the
  only check. A fact always goes to the personal bank.
- **Local mode (step 4).** The tenant is `local` and the personal bank is `user-local`. There is one user, so project banks are
  `project-<hash>` with no check and no `project` table. The memory tools call the in-process memory port: no route, no token.
  A later sign-in does not move `user-local`. A later command, `tab-recap memory republish`, re-sends the ledger's long-lived
  facts into the signed-in user's banks.

### D7. Recall, and the loop guard

| Option | For | Against |
| --- | --- | --- |
| A. Expose Hindsight's MCP to agents | No new tools | No OIDC, one shared key, any bank reachable (H4, H5) |
| **B. New agent tools through the relay, the engine calls Hindsight** | Access is checked per user. One path for tools and briefs | Two new tools and a route |
| C. The engine injects memories into every prompt | Agents need no tool | Costs tokens on every turn. Cannot be asked a question |

**Decision: B.**

- Agents recall through `memory_recall` and `memory_reflect`, next to the `recap_*` tools. Path in remote mode: relay, then
  `hooks.sock`, then the edge, then `POST /api/v1/memory/_/recall/` on the engine, then Hindsight. In local mode the edge calls
  the in-process memory port.
- **Several banks.** Hindsight recall and reflect take one bank each (H1). Recall calls each allowed bank and merges the results
  by score. Reflect takes one bank.
- The engine's job runner also recalls for compaction briefs and handoffs (project bank, current repo tag). The recall happens in
  the job, so the model has `engine.jobs -> memory.server`.
- **Loop guard.**
  - **A recalled memory is not evidence.** The proposal reviewer and the writer gates refuse a fact whose only support is a memory
    tool result.
  - **The reader's match rule.** A transcript entry is `kind: memory` when it is the result of a tool call whose name ends with
    `memory_recall` or `memory_reflect`. Every registered transcript reader uses that one harness-agnostic contract (currently
    `claude`, `codex`, `opencode`, and the planned `antigravity` JSONL reader), because each harness spells the tool name in its
    own way (an MCP prefix in one, a plain name in another).
  - **OpenCode tool-result gap.** On `v3.22.3`, `src/adapters/transcripts/opencode/parts.ts:23` only emits tool **calls**, not
    tool **results**. Emitting tool results there is a prerequisite for OpenCode to participate in the `kind: memory` loop guard
    and D2 chunk redaction.
  - **The marker.** Recalled text that the engine puts into a restore text or into a brief is wrapped as
    `<memory ref="<fact id>">…</memory>`. The edge types that text into the lane and the harness may echo it, so every reader
    maps a marked span in a transcript entry to `kind: memory`.
  - **The support rule.** A new fact needs support from a user turn or from a tool result that is not a memory. Assistant text
    alone does not support a fact when a memory entry is in the same chunk.
  - **The kind of a turn.** The engine resolves each `TurnRef` of a proposal to a stored entry (D2) and reads its `kind`.
  - A recalled memory shown to an agent carries its source (fact id, date, repo) and the words "may be stale".
- Closing a fact deletes its memory (D6), so a wrong fact stops coming back.

### D8. Deployment (Kubernetes)

| Option | For | Against |
| --- | --- | --- |
| A. One monolith pod | One thing to run | The publisher and the jobs scale with the API. A slow model call holds a request thread |
| **B. One image, three roles by flag: `api`, `jobs`, `publisher`** | One build. Each role scales alone | A queue in Postgres |
| C. Three images | Strict separation | Three builds and three version pins for one code base |

**Decision: B.**

- `api`: stateless, N replicas, behind an Ingress with TLS. `jobs`: model jobs from a Postgres queue. `publisher`: the memory outbox.
- **One running job per scope.** The queue key is the scope. A job is claimed with `FOR UPDATE SKIP LOCKED` on that key, and a
  recap job and a review job share it. Today one process and one `slot.flight` per scope give this (`recap-job.ts:122-124`).
  A recap run reads, calls the model (tens of seconds), folds and writes, so no lock can span it. The write checks
  `Recap.version` and runs the fold again when it changed.
- **Debounce and pacing** are a `runAfter` time on the queue row, not a `setTimeout` per scope in one process.
- **Writes take `pg_advisory_xact_lock`** per scope, so a connection pooler in transaction mode is safe. SQLite's single writer
  is gone (`seams.md` Q6, item 1).
- **Events.** `seq` comes from a counter row per tenant, updated in the same transaction as the event: the row lock orders the
  commits, and a reader never skips a lower `seq` that commits late (a sequence is not ordered by commit, and a sequence per
  tenant is DDL per tenant). A held `GET /api/v1/events/` on one replica wakes on `LISTEN`/`NOTIFY` from the replica that wrote.
  The listener uses a direct connection, and a short poll (1 s) is the fallback.
- **Packages the image can import (M14).** Today the job adapters and prompts, the proposal review and the engine repositories
  sit in `tab-recap/src/adapters/job/` and `.../db/`, and 3.1 builds the `endpoint` backend in `src/adapters/harness/`. The image
  cannot import `tab-recap/`. Group 5 moves them into packages (D12). The core module `session-ledger` holds no adapter.
  `src/adapters/db/merge/` (`v3.21.0` `import-sessions`) is edge-only and stays out of `packages/session-ledger-sqlite`.
- **Postgres** by an operator (CloudNativePG): databases `engine`, `hindsight` (pgvector) and `authentik`.
- **Hindsight** by its Helm chart (`oci://images.hindsight.ai/charts/hindsight`, H6), with an external Postgres, the API key on,
  and MCP off or not routed. A NetworkPolicy lets only the engine reach Hindsight. The LLM, the embeddings and the reranker
  through the model gateway are **to be confirmed** (H6 is UNCLEAR on the exact settings, and the embeddings and the reranker
  were not checked): probe 4.11.
- **Authentik** by the `authentik/authentik` chart (A5), with an external Postgres.
- **Model gateway:** LiteLLM, provider keys in Secrets.
- **Migrations:** a fresh squashed Postgres baseline (drizzle `pg-core` twins), not a replay of the 25 SQLite migrations
  (`seams.md` Q6, item 5). A migrator Job takes an advisory lock. The SQLite conformance test runs against the Postgres adapter too.
- Edge-only tables stay in the edge's SQLite: `request` (it goes away in `daemon-api` MR 8), `column_state`, `tab_visibility`,
  `tab_host`, `closed_lane`, `*_worktree`, `pane_*`, `handoff_answer`, `ask`, `compact_ask`, `feed_cursor`, `transcript`,
  `transcript_floor`.

### D9. The edge when the engine is remote

Answers B5, S5 and S7.

| Option | For | Against |
| --- | --- | --- |
| A. Every read awaits the engine | No cache to keep right | The hook answer has a 1.5 s deadline and the column renders per frame. An outage blanks both |
| **B. A read cache fed by the engine's event stream** | The hot reads stay local and fast. Offline works | A cache to invalidate. Stale data is possible |
| C. Replicate the whole ledger to the edge | Full offline | Two writers. Defeats the engine |

**Decision: B.**

- **`remote` needs `sessionScopes` `on` and `sessionShare` `on`** (`src/daemon/engine-wire.ts:73-74`, `src/adapters/db/scoped-reads.ts:150`). A lane with no session id gets no recap in remote mode. This is why the `view`
  fallback goes away in the same step as the service (D12 step 6).
- **Cache tables at the edge:** the recap per scope, the open facts per session, and the facts closed inside the hook feed's
  window. All are keyed by `sub` (D5). They are fed by the engine's event stream (`GET /api/v1/events/`, D11). On a `sub`/tenant
  change, the edge also invalidates the desktop mod's `SHARED.columnCache` (`desktop/mods/tab-recap/column-cache.js`).
- **Who reads the cache.** The column render, the Desktop publisher, the hook feed on `UserPromptSubmit` (deadline 1.5 s,
  fail-open: a cache read must fit it), and the restore after `/clear` and `PreCompact` read the cache (`seams.md` Q4, rows 1-5).
  The hook feed needs the open facts, `recentlyClosed` and `allOf` (`feed-facts.ts:41,83-84`): the cache holds open facts and the
  facts closed in the window. The agent tools' `list` reads the cache, and `submit` goes to the engine.
- **The restore text is rendered at the edge** from the cached facts, as the `restore` plug does today
  (`engine-wire.ts:103-106`). There is no route for it. `POST …/_/compacted/` records the compaction and answers the engine's
  own `Restore`, for the compaction path only.
- **Awaited calls:** the expanded view, the handoff and the briefs call the engine and wait. A brief is split into "gather at
  the edge" and "write at the engine" (S5): the edge sends `{material, recent, history, correction}` and gets text back.
- **No chunk outbox.** When the engine is unreachable, the edge pushes nothing and keeps its place by the resume state. It
  reads the transcript again from the engine's cursor when the engine returns (D2). The column shows "engine offline" and the
  last cached recap. A drain after an offline time can meet `429002`: the edge obeys `Retry-After`.
- **Events (B5).** The edge subscribes to the engine's stream and maps a `scope` back to tab and lanes, including `hc:`
  pseudo-tabs for standalone `herdr-core` terminals (`src/adapters/herdr-core/seen.ts:6,11`, `src/ports/recap-host.ts:21`, where
  `tabId` is `hc:<encoded address>` when `terminal.tab` is null). The Desktop bus keeps its own topics and shape. An event does not
  carry the data: the edge reads `GET …/recap/` (or the facts) after an event and then writes the cache.
- **The edge no longer drops pending proposals at start** (S7). The engine owns them. A restarted edge asks the engine.

### D10. Effect on `daemon-api`

| Option | For | Against |
| --- | --- | --- |
| A. A second local API for the account | Clean split | Two sockets and two token paths for clients |
| **B. Grow `daemon-api` by a few routes and settings** | One local API. Clients already know it | The contract grows |
| C. Sign in by a CLI that writes the token itself | No new routes | The CLI holds the token. Two writers. Breaks D5 |

**Decision: B.** Unchanged: the listeners, the conventions, the errors and all current routes. New:

- `GET /api/v1/account/`: signed in or not, user, groups, engine URL, state.
- `POST /api/v1/account/_/login/`: starts the device flow, answers `userCode`, `verificationUri`, `expiresAt` and `text`.
- `DELETE /api/v1/account/`: sign out and forget the refresh token.

They serve `tab-recap login`, `logout`, `whoami` and the mod.

- **Settings** gain `engine` (`local|remote`), `engineUrl`, `memory` (`on|off`) and `redactPatterns` (extra redaction patterns,
  one per line). Add `engine` and `engineUrl` to `daemon-api`'s `RESTART_ENVS` (`appliesOn: 'restart'`), because the daemon
  chooses the `EnginePort` adapter once at boot. `backend` gains `endpoint`, with `endpointUrl`, `endpointProtocol` and `endpointKeyEnv`. The settings ship with
  the step that needs them: `engine` and `engineUrl` in step 2, `endpoint*` in step 3, `memory` and `redactPatterns` in step 4.
- **Health** `features` gain `account`, `engine-remote` and `memory`. **Events** gain the topics `account` and `engine`
  (connected, offline).
- **Error** `503004 engine-unreachable`, only where an answer cannot come from the cache. A sign-in that Authentik does not
  answer is `503001`.
- The lead fixes the text of `daemon-api` D16 itself. This change does not edit that folder.

### D11. The engine API, a second contract

| Option | For | Against |
| --- | --- | --- |
| A. Reuse the daemon API's routes | One contract | The daemon API is about tabs, lanes and hosts. The engine is about sessions, facts and memory |
| B. GraphQL or gRPC | Typed streams | New tooling. A mod can only `fetch` HTTP, and house style is REST |
| **C. A second REST contract with the same conventions** | Same habits, same error shape. Own scope | Two contracts to keep in step |

**Decision: C.** The contract is `api/main.tsp`. Conventions as in `daemon-api`: `/api/v1/`, trailing slash, camelCase, the error
shape `{code, error, message, detail}`, `Idempotency-Key`, lists as `{results}`. Auth: `Authorization: Bearer <JWT>` on every
route but health.

| Route | Purpose |
| --- | --- |
| `GET /api/v1/health/` | probe, no token |
| `GET /api/v1/me/` | tenant, groups, banks |
| `POST /api/v1/sessions/` | follow a session (the session id in the body, a repeat is safe): agent kind, machine, cwd hash, repo, branch, web, title, visibility |
| `GET /api/v1/sessions/{session}/` | one session with the engine's cursor, for the edge's resume after `409010` or an offline time |
| `DELETE /api/v1/sessions/{session}/` | unfollow |
| `POST /api/v1/sessions/{session}/chunks/` | push a redacted chunk with `cursorBefore`, `cursorAfter`, `visibility`, settings snapshot. `202` |
| `POST /api/v1/sessions/{session}/_/turn-ended/` | `cause`, `attention` |
| `POST /api/v1/sessions/{session}/_/started/` | carry across `/clear` and resume |
| `POST /api/v1/sessions/{session}/_/compacted/` | records the compaction, answers the restore text |
| `GET /api/v1/sessions/{session}/recap/` | the recap document |
| `GET /api/v1/sessions/{session}/facts/` | `?state=open\|closed\|all`, `?closedSince=` |
| `GET /api/v1/sessions/{session}/history/` | history facts, `?closedSince=` |
| `POST /api/v1/sessions/{session}/briefs/` | compaction brief from edge material. `202`, then `GET /api/v1/briefs/{id}/?wait=` |
| `POST /api/v1/sessions/{session}/proposals/` | an agent's proposal (close or add). `202`. `GET /api/v1/proposals/{id}/?wait=` (up to 45 s) |
| `GET /api/v1/events/?since=&wait=` | the event feed, same shape as daemon-api events, topics `recap`, `facts`, `proposals`, `memory` |
| `POST /api/v1/memory/_/recall/` | `query`, `banks?`, `tags?`, `budget`. The engine checks bank access |
| `POST /api/v1/memory/_/reflect/` | `query`, one `bank?`, answers text |
| `GET /api/v1/memory/banks/` | the banks the caller may use |
| `POST /api/v1/projects/` | admin only: map a remote hash to a group |
| `DELETE /api/v1/projects/{id}/` | admin only: remove the map |
| `DELETE /api/v1/tenants/{tenant}/` | admin only: delete a tenant's engine rows, its personal bank and, when asked, its facts in project banks (O8) |

New error words: `401002 token-expired`, `403002 forbidden-bank`, `403004 not-admin`, `404008 unknown-session`, `409010
stale-cursor` (a push whose `cursorBefore` is not the engine's cursor and whose `cursorAfter` is not either), `413002
chunk-too-large` (a chunk body over 1 MiB), `503005 memory-unavailable`. The contract adds `403003 missing-scope`,
`404009`-`404012` (unknown brief, proposal, fact, project), `409011 session-not-followed`, `409012 project-exists` and
`429002 rate-limited`.

**One number, one meaning, across both contracts.** The engine reuses a `daemon-api` code only where the case is the same: the
body over 64 KiB is `413001 payload-too-large` in both, and `400001`, `400002`, `401001`, `404001`, `405001`, `409002
not-open`, `409009`, `415001`, `500001` and `503001` too. Every new case gets a number that neither contract uses yet. So
`503004` stays the daemon's `engine-unreachable`, and the engine's `memory-unavailable` is `503005`.

**Which of the two session errors.** Follow comes first, then started. A call on a session id with no session row (reads, a
push, a `_/started/` for a new id after `/clear` that no follow has named yet) answers `404008 unknown-session`. A write on a
session that was unfollowed with `DELETE` (a push, a turn end, a proposal, a brief) answers `409011 session-not-followed`.
Reads of an unfollowed session still answer, because its facts are kept.

**The path carries only the session id.** A harness's session id is unique for a tenant. The agent kind comes in the follow
body and cannot change after it (`400001`). The tenant comes from the token, never from the client.

### D12. Build order, each step ships alone

| Option | For | Against |
| --- | --- | --- |
| A. Build the cluster first | One big demo | Nothing is tested until the end. Memory value unproven |
| **B. Refactor, then memory in local mode, then the packages, then the service, then sign-in** | The memory idea is tested before any cluster work. Each step is a merge request | The service waits behind earlier steps |
| C. Service first, memory last | Fast to a running engine | The hardest unknown (does recall help?) comes last |

**Decision: B.**

1. Finish `daemon-api` (local).
2. Async ports and `EnginePort` with the in-process adapter (D3). No behaviour change. The settings `engine` and `engineUrl`.
3. The `endpoint` backend (D4).
4. The memory publisher **in local mode**, to a Hindsight instance with an API key (D6), single user, tenant `local`. This tests
   the memory idea before any cluster work. The memory tools for agents (D7). The API key in an env var on the laptop is a test
   step for one user: G3 holds from step 7.
5. Move the job adapters, the prompts, the proposal review, the `endpoint` backend and the engine repositories into packages that
   the image can import (D8). No behaviour change.
6. The engine service: the Postgres adapter, the engine API, the `remote` adapter, the edge cache (D8, D9, D11). `remote` needs
   `sessionScopes` `on` and `sessionShare` `on`, and the `view` fallback goes away for the remote engine (D2).
7. Authentik: device flow, JWT check, project banks by group (D5, D10).

## The blockers and the softer couplings

Each row of `seams.md` Q7 has an answer.

| # | Blocker | Answered by |
| --- | --- | --- |
| B1 | Model jobs run local CLIs (`ports/harness.ts:53`, `harness-makers.ts:22-27`) | **D4**: the `endpoint` backend |
| B2 | The job reads edge files (`recap-job.ts:159-168`, `SessionCursor.transcript`) | **D2**: the edge pushes a redacted chunk and owns the cursor |
| B3 | All store ports are sync (`contract/records.ts:114-128`) | **D3**: async ports. **D8**: the Postgres adapter |
| B4 | The engine key is half a tab (`TaskId`, `proposal.view`, `.pane`, `scoped-recaps.ts:17-21,27-40`) | **D2**: the session key. **D12** step 6 retires `view` scopes for the remote engine |
| B5 | `recap-written` and the board are called in-process (`engine-wire.ts:107-113`) | **D9**: an event subscription and a scope-to-lane map at the edge. **D11**: the events route |

| # | Coupling | Answered by |
| --- | --- | --- |
| S1 | `loadSettings()` is read per call (`engine-wire.ts:39-45,93-102`) | **D2**: a settings snapshot on each push |
| S2 | `visible(scope)` reads the board and the viewers (`engine-wire.ts:101`) | **D2**: `visibility` on each push and on follow |
| S3 | `DisplayedWriter` reads the scope book (`engine-wire.ts:87`) | **D2**: `title` on `POST /sessions/` |
| S4 | `FlooredRegistry` reads floors in the engine's DB (`engine-wire.ts:89`) | **D2**: floors stay at the edge |
| S5 | `Briefing` mixes edge reads and engine calls (`src/recap/application/compaction-briefing.ts:42`) | **D9**: gather at the edge, write at the engine (`briefs`, D11) |
| S6 | `afterRun` and `republish` close over the daemon (`engine-wire.ts:108-110`, `daemon/proposals.ts:24,46`) | **D3**: events become a subscription |
| S7 | A daemon start drops every pending proposal (`daemon/proposals.ts:49`) | **D9**: the engine owns proposals |
| S8 | Two copies of the forbidden words (`engine-wire.ts:24`) | **D3**: one copy in `session-ledger`, kept by the engine |
| S9 | The i18n catalogs are split in two | **D3**: the engine image carries only `session-ledger/src/i18n/` |
| S10 | The time zone is read where the document is built (`src/recap/application/compaction-briefing.ts:65`) | **D2**: the edge sends its time zone |

## Risks

| Risk | Mitigation |
| --- | --- |
| A secret reaches the engine or Hindsight in a chunk, a brief, a proposal or a fact | The redaction rules (D2) run at the edge before any push and on a fact before its outbox row. A test feeds known secret shapes into each field of the table. O2 |
| A recalled memory feeds a new fact, and a wrong fact loops | The loop guard (D7): marked memory results, the marker in restore texts and briefs, and the support rule. Closing a fact deletes its memory |
| A wrong or stale memory misleads an agent | Every recalled memory carries source, date and "may be stale". Closing `wrong` deletes it |
| One tenant's data reaches another tenant | The daemon cache, the resume state, and `SHARED.columnCache` are scoped to `sub` and dropped/invalidated on a sign-in with another `sub` (D5). A project bank needs a `project` row and the group (D6) |
| Authentik tokens carry no `groups`, or `sub`, `aud` or the scope claim differ from the design | A probe before step 7 (O5, 7.1). Fallback for `groups`: the engine reads userinfo and caches it |
| Hindsight has no OIDC and one shared key | Only the engine reaches Hindsight (NetworkPolicy). The engine checks banks on every call |
| The async refactor breaks local mode | Behaviour-neutral steps first, with the existing e2e tests unchanged (D3, D12 step 2) |
| Two writers per scope on Postgres | One running job per scope, a version check with a re-fold, and a per-scope advisory lock (D8). The conformance test runs on both adapters |
| An event is lost and the cache misses a change | `seq` from a counter row per tenant in the event's transaction (D8) |
| Edge cache serves stale answers | The event stream invalidates it. The column says "engine offline" when the stream is lost |
| A pushed chunk is lost or applied twice | The edge resumes from the engine's cursor, and `409010 stale-cursor` handles a wrong start (D2) |
| Hindsight is down, so a fact does not become a memory | The memory outbox retries with backoff, then `failed`. The ledger is unaffected (D6) |
| A model endpoint has no price, so cost is unknown | Cost `unknown` is a valid state, as today when a backend gives no cost |
| The licence of Hindsight differs between sources | O6: read the LICENSE file before deploy |
| The contract in `api/main.tsp` and the code drift apart | A contract test reads the generated OpenAPI and checks every path, method and error word against the route table, as in `daemon-api` |
| Three Helm charts and an operator are a lot to run | The first memory test needs none of them (D12 step 4). Cluster work starts only after it |

## Open questions

| # | Question | Recommendation |
| --- | --- | --- |
| O1 | One user or a team? | Team-ready from the start: tenant is `sub`, project banks by group. A one-user deployment has one tenant |
| O2 | What leaves the machine? | Redacted chunks, and with `memory` `on` the redacted accepted facts. Never raw transcript files |
| O3 | Who reads memory? | Both: agents through `memory_*` tools, the engine for briefs and handoffs |
| O4 | Where does the ledger live? | In the engine when `remote`. The edge keeps a cache. Local mode keeps SQLite |
| O5 | Are `groups`, `sub`, `aud` and the `recap` scope claim in Authentik access tokens as the design says? | Probe once against the real instance (7.1). Fall back to userinfo for `groups` |
| O6 | Hindsight licence (MIT on GitHub, Apache 2.0 in the OpenAPI) | Read the LICENSE file before deploy |
| O7 | Project bank key | The normalised git remote URL, hashed (`project-<sha256[:16]>`), plus a `project` row that names its group. A repo with no remote gets none |
| O8 | Data deletion and retention | `DELETE /api/v1/tenants/{tenant}/` (admin): deletes the tenant's engine rows, and `DELETE /banks/user-<sub>`. The documents that `memory_document` lists in project banks stay by default (`isProjectKept`) and go when asked. Chunk entries go after `chunkRetentionDays` (7). Memory is deleted by document id, never by tag |
