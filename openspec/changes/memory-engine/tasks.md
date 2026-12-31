# Tasks: an engine service, and a memory that feeds itself with facts

Paths are under `tab-recap/` unless they start with `packages/` or `openspec/`. The groups follow the build order D12 in
`design.md`. Each group from 2 on is its own merge request and ships alone. Every group that touches code ends when the plugin
gates pass (`bash gates/run.sh lint` and `bash gates/run.sh test`, from `tab-recap/`). Tests are end-to-end over each public API,
in the test process, on mock data: no real service, CLI or process.

## 1. The design

- [x] 1.1 This change: `proposal.md`, `design.md`, `tasks.md`, `specs/tab-recap/memory-engine/spec.md`, `api/main.tsp` and `c4/`. Verify:
      `openspec validate memory-engine --strict` passes.
- [ ] 1.2 The owner answers O1-O8 in `design.md`. The author then updates the design to match, before group 3 starts.
- [ ] 1.3 The `daemon-api` change is finished (D12 step 1). Verify: its tasks are done and its routes are on `main`.

## 2. Async ports and `EnginePort` (D3, D12 step 2)

- [ ] 2.1 `Records`, `FactStore` and `Stories` return `Promise` (`packages/session-ledger/src/contract/records.ts`). The SQLite
      adapter wraps its sync code. Note: `engineOver` (`packages/session-ledger/src/facade/create-engine.ts:120-128`) plugs
      `source.transcripts` and `store.ledger`, not `source.sessions` / `store.facts`. Verify: the SQLite conformance test passes
      unchanged.
- [ ] 2.2 `Engine.history` and `Engine.compacted` return `Promise` (`contract/engine.ts`), and every caller awaits them. Coordinate
      any `Engine.curate` signature change with `daemon-api` MR 2.
- [ ] 2.3 `run-fold.ts` reads, folds with the pure `apply`, then writes. `throwingLedger` and `foldedRun` stop reading inside a
      sync callback. Verify: a test on the fold runs with an async fake store.
- [ ] 2.4 `source.transcripts` (the legacy plug wired in `create-engine.ts:120-128`, not `source.sessions`) becomes
      `Engine.ingest(scope, key, chunk)`. A local `SessionSource` shim at the edge keeps reading files. Verify: a recap run in
      local mode gives the same facts as before on a recorded transcript.
- [ ] 2.5 Events (`turn-recorded`, `accomplishment-established`, `recap-written`) become a subscription (`Engine.subscribe`).
      `afterRun` and `republish` stop closing over the daemon (S6).
- [ ] 2.6 One copy of the forbidden words in `session-ledger`, kept by the engine (S8). The settings snapshot carries `keepInput`
      and the other per-call settings (`language`, `writerView`, `pipeline`, `closeEvidence`, `debounce`, `pacing`), not a word
      list. The engine image takes only `session-ledger/src/i18n/` (S9).
- [ ] 2.7 `EnginePort` and the `in-process` adapter. The settings `engine` and `engineUrl` (added to `RESTART_ENVS` in
      `daemon-api`). `src/daemon/engine-wire.ts` builds the adapter chosen by the setting `engine`. Verify: with `engine` `local`,
      every existing end-to-end test passes unchanged.

## 3. The `endpoint` backend (D4, D12 step 3)

- [ ] 3.1 `src/adapters/harness/endpoint.ts` implements `HarnessPort` with `fetch`. Add `endpoint` to `MAKERS`
      (`src/daemon/harness-makers.ts`) as a stateless model-job runner, distinct from local agent harnesses such as `antigravity`.
      Group 5 moves it into a package.
- [ ] 3.2 The `openai` protocol: chat or responses, structured output from a schema. Verify: an end-to-end test against an
      in-process fake endpoint.
- [ ] 3.3 The `anthropic` protocol: Messages, structured output from a schema. Verify: the same test on a fake.
- [ ] 3.4 Cost from usage tokens and a price table. A model with no price gives cost unknown. Verify: a test for each.
- [ ] 3.5 The settings `endpointUrl`, `endpointProtocol` and `endpointKeyEnv`, and `backend` accepts `endpoint`. The key is read
      from the named env var only. Verify: a test shows the key is not written to `config.env`.

## 4. The memory publisher in local mode, and the memory tools (D6, D7, D12 step 4)

- [ ] 4.1 The settings `memory` (`on|off`), default `off`, and `redactPatterns`. The tenant of local mode is `local`, the personal
      bank `user-local`. Verify: with `off`, no outbox row and no call to Hindsight.
- [ ] 4.2 The memory outbox table in the SQLite store (migration), written in the same transaction as the ledger change, with one
      live row per `(fact, bank)` and the newest intent winning, and the table `memory_document (fact, bank, state, updatedAt)`.
      Verify: a rolled-back change leaves no row, and a fact accepted and then closed leaves one row with the delete intent.
- [ ] 4.3 The fact-to-document mapping: sections, content, `timestamp`, tags, and `metadata.ref` (one JSON string, at most 2 KB).
      The triggers of D6 (a writer run, an accepted `add` proposal, a `need` closed as `answered`, a delete close, a text
      change). Verify: one test per section, and `goal`, `now`, `next` and open `needs` give nothing.
- [ ] 4.4 The redaction module in `packages/session-ledger`: the pattern list, `redactPatterns`, the mark `[redacted:<rule>]`. It
      runs on a fact before its outbox row. Verify: a test with known secret shapes in a fact's text, `why` and answer.
- [ ] 4.5 The publisher: retain with `document_id`, `update_mode` `replace` and `async: false`; backoff 2 s doubling to 5 min, at
      most 20 attempts, then `failed`; the state shown in health and `Session.outbox`. Verify: a retry leaves one document on a
      fake Hindsight, and a row that fails 20 times is `failed`.
- [ ] 4.6 Delete on `wrong`, `superseded`, `merged` and `rewritten`, from every bank that `memory_document` lists. Retain again
      on a text update. Keep on `done` and `answered`.
- [ ] 4.7 The Hindsight client (retain, delete, recall, reflect, banks) with an API key from an env var. Verify: tests on a fake.
- [ ] 4.8 The bank rules in local mode: `user-local` always, `project-<hash>` by hash with no check. The repo hash from the
      normalised remote. A repo with no remote has no project bank. The bank id rule of D6.
- [ ] 4.9 The tools `memory_recall` and `memory_reflect` in the agent-tools relay (`src/adapters/hooks/agent-route.ts`,
      `src/recap/application/agent-tools.ts`), listed only when `memory` is `on`, calling the in-process memory port. Recall over
      several banks merges by score. Reflect takes one bank.
- [ ] 4.10 The loop guard: every registered transcript reader (currently `claude`, `codex`, `opencode`, and the planned
      `antigravity` JSONL reader) marks a result of a tool whose name ends with `memory_recall` or `memory_reflect` as
      `kind: memory`, and maps a marked `<memory ref="…">` span to `kind: memory`. Prerequisite for OpenCode: extend
      `src/adapters/transcripts/opencode/parts.ts:23` to emit tool results (today it emits tool calls only). The proposal reviewer
      and the writer gates refuse a fact whose only support is a memory result, and assistant text alone does not support a fact
      when a memory entry is in the same chunk. Recalled memories carry source and "may be stale". Verify: a test over all
      registered readers, and a test for a memory restated by the assistant.
- [ ] 4.11 The engine recalls for compaction briefs and handoffs (project bank, current repo tag) and wraps the text in the marker.
- [ ] 4.12 Run it for a week against one real Hindsight instance, single user. Probe: the gateway as Hindsight's LLM, its
      embeddings and its reranker; whether a bank is created on first retain; that a delete after a retain with `async: false`
      sees the document; what a `replace` costs in LLM calls. Verify: the owner decides whether recall helps, before group 5 starts.

## 5. Packages the image can import (D8, D12 step 5)

- [ ] 5.1 Move the job adapters (`src/adapters/job/`), the prompts and the proposal review into a package. Verify: the package
      imports nothing from `tab-recap/`, and every existing end-to-end test passes unchanged.
- [ ] 5.2 Move the `endpoint` backend (`src/adapters/harness/endpoint.ts`) into a package. Verify: the same.
- [ ] 5.3 Move the engine repositories (`src/adapters/db/`) into `packages/session-ledger-sqlite`, **excluding**
      `src/adapters/db/merge/` (`v3.21.0` `import-sessions`), which is edge-only. Verify: the SQLite conformance test passes there.
- [ ] 5.4 A build check that the engine image's entry imports only packages. Verify: a test fails when `tab-recap/src` is imported.

## 6. The engine service (D8, D9, D11, D12 step 6)

- [ ] 6.1 `packages/session-ledger-postgres`: `pg-core` twins of the engine tables and a squashed baseline. The `scope` table
      replaces the foreign key to `tab(id)`. `uuid`, `jsonb`, `bigint` and `boolean` replace the SQLite types. New tables: the
      job queue, the event counter row per tenant, the chunk entries, `project` and `memory_document`.
- [ ] 6.2 A migrator Job with an advisory lock. Verify: two migrators at once apply the baseline once.
- [ ] 6.3 The Postgres adapter for `Records`, `FactStore`, `Stories`, with `pg_advisory_xact_lock` on writes. Verify: the
      conformance test (`session-ledger-sqlite/test/e2e/conformance.test.ts`) runs against both adapters.
- [ ] 6.4 The job queue in Postgres (`FOR UPDATE SKIP LOCKED`, key = scope, recap and review jobs share it, debounce and pacing as
      `runAfter`) and the `jobs` role. The recap write checks `Recap.version` and folds again on a mismatch. Verify: two runners
      never take one scope, and a review that lands between a run's read and write makes the run fold again.
- [ ] 6.5 The `publisher` role over the Postgres memory outbox and `memory_document`.
- [ ] 6.6 The `api` role: the routes of `api/main.tsp`, the conventions of `daemon-api`, `Idempotency-Key`. The event feed takes
      `seq` from a counter row per tenant in the event's transaction, and wakes a held request by `LISTEN`/`NOTIFY` with a short
      poll as a fallback. Verify: a contract test reads the generated OpenAPI and checks every path, method and error word against
      the route table, and a test with two writers in parallel misses no `seq`.
- [ ] 6.7 The error words `401002`, `403002`, `403003`, `403004`, `404008`-`404012`, `409010`, `409011`, `409012`, `413001`,
      `413002`, `429002` and `503005`, and the reused `400001`, `400002`, `401001`, `404001`, `405001`, `409002`, `409009`,
      `415001`, `500001` and `503001`, each with a test. A test for the order of `404008` and `409011`.
- [ ] 6.8 The chunk push: the edge's redaction step over the fields of D2, the 256 KiB size rule with `isMore` and `[clipped]`, and
      the `gap` note. Verify: known secret shapes never appear in any pushed field.
- [ ] 6.9 The engine keeps the entries of each session's chunks for `chunkRetentionDays` (7). The edge pushes the pending chunk
      before it posts a proposal. The engine resolves a `TurnRef` to an entry and reads its `kind`. Verify: a proposal citing a
      memory entry is refused, and old entries are deleted.
- [ ] 6.10 The `remote` adapter of `EnginePort`. `remote` needs both `sessionScopes` `on` and `sessionShare` `on`
      (`src/daemon/engine-wire.ts:73-74`, `src/adapters/db/scoped-reads.ts:150`), and a lane with no session id gets no recap.
      Verify: the same end-to-end tests as the `in-process` adapter pass against an in-process engine API (the tests that use
      `view` scopes run on session scopes).
- [ ] 6.11 The edge read cache (recap per scope, open facts, facts closed inside the feed's window), keyed by `sub`, fed by the
      event stream (an event, then a read, then the cache write). The column render, the Desktop publisher, the hook feed and the
      restore read it (`seams.md` Q4, rows 1-5). The restore text is rendered at the edge from the cached facts. The agent tools'
      `list` reads the cache, `submit` goes to the engine.
- [ ] 6.12 The resume state (the engine's cursor per session), keyed by `sub`, and the "engine offline" state. Verify: after an
      offline time the edge reads the engine's cursor and pushes from there, with no gap and no repeat; a missing transcript file
      pushes a `gap` note; a sign-in with another `sub` drops the cache, the resume state, and the desktop mod's
      `SHARED.columnCache` (`desktop/mods/tab-recap/column-cache.js`).
- [ ] 6.13 Briefs split into "gather at the edge" and "write at the engine" (S5), through `POST .../briefs/`, with the brief body
      limit of its own. Handoff and the expanded view await the engine. The job runner recalls for the brief.
- [ ] 6.14 The engine owns pending proposals. `src/daemon/proposals.ts` stops dropping them at start (S7).
- [ ] 6.15 With `engine` `remote`, session scopes are the only scopes. Remove the `view` fallback in
      `src/engine/scoped-recaps.ts:17-21,27-40` for that adapter. `proposal.view` and `proposal.pane` move to the edge. Verify: a
      proposal at the engine holds neither.
- [ ] 6.16 The edge maps a session's events back to its tab and lanes (B5), including `hc:` pseudo-tabs for standalone
      `herdr-core` terminals (`src/adapters/herdr-core/seen.ts:6,11`, `src/ports/recap-host.ts:21`). Verify: a `recap-written`
      event for a session updates the right column and `hc:` lane.
- [ ] 6.17 The `recap-engine` image with the roles `api`, `jobs` and `publisher`, and the Helm manifests. NetworkPolicy: only the
      engine reaches Hindsight.
- [ ] 6.18 CloudNativePG databases `engine`, `hindsight` and `authentik`. Hindsight by its chart with the model gateway as LLM
      and the API key on. LiteLLM with provider keys in Secrets.

## 7. Authentik (D5, D10, D12 step 7)

- [ ] 7.1 Probe the real instance and record the answers in `design.md`: does the access token hold `groups` (O5)? The `sub` claim
      (its mode and its characters), `aud`, the `recap` scope claim, and whether a rotated refresh token comes back (A4).
- [ ] 7.2 The provider: a signing key, the scope mapping `recap`, the device-code flow set as the brand's default code flow.
- [ ] 7.3 The engine's JWT check against the cached JWKS (RS256 only). Verify: a bad signature, an expired token and a wrong
      audience are each refused.
- [ ] 7.4 Tenant from `sub`, groups from the token or from userinfo (cached). Verify: a test for each source.
- [ ] 7.5 Bank access on every recall and reflect: `403002 forbidden-bank`. `GET /api/v1/memory/banks/`. The `project` table and the
      routes `POST /api/v1/projects/` and `DELETE /api/v1/projects/{id}/` for the admin group (`adminGroup`). Verify: a fact goes to
      a project bank only with a row and a matching group; another token gets `403004` on the routes.
- [ ] 7.6 The daemon's device flow and the token file at `<state>/auth/token.json`, mode 0600, written only by the daemon. One refresh
      at a time, a rotated refresh token saved before use, the `interval` and `slow_down` of the flow, a held events call ended at
      `exp`, and the state `expired`. Verify: the file's mode, a refresh on `401002` shared by ten calls, and a rotated token saved.
- [ ] 7.7 The `daemon-api` routes `GET /api/v1/account/`, `POST /api/v1/account/_/login/` and `DELETE /api/v1/account/`. Update
      the `daemon-api` contract and its route table.
- [ ] 7.8 The health features `account`, `engine-remote` and `memory`, the topics `account` and `engine`, and the error
      `503004 engine-unreachable`. (The settings ship in groups 2, 3 and 4.)
- [ ] 7.9 The CLI commands `login`, `logout` and `whoami` as thin clients of the account routes.
- [ ] 7.10 Memory tools through the relay with the bearer token added at the edge in remote mode. Verify: the agent's environment
      never holds it.
- [ ] 7.11 `tab-recap memory republish`: re-sends the ledger's long-lived facts into the signed-in user's banks (local to remote).
- [ ] 7.12 Deleting a tenant (O8): `DELETE /api/v1/tenants/{tenant}/` for the admin group deletes the engine rows, `user-<sub>`
      and, when asked (`isProjectKept` false), the documents that `memory_document` lists in project banks. Chunk entries go after
      `chunkRetentionDays`. Verify: a test on fakes.

## 8. Close the change

- [ ] 8.1 Update `CONTEXT.md` with the new nouns (**Engine**, **Edge**, **Memory**, **Bank**, **Chunk**).
- [ ] 8.2 Archive this change when its last merge request ships.
