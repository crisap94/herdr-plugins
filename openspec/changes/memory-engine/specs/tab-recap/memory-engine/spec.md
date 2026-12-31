## Purpose

The memory engine moves tab-recap's ledger and model jobs behind one async port, so they can run in a shared service. It turns
the facts that the ledger accepted into memories in Hindsight, and it lets agents recall them. Users sign in with Authentik.
The edge stays on the operator's machine, and local mode keeps working with no account.

## ADDED Requirements

### Requirement: The engine port has a local mode and a remote mode

The edge SHALL reach the engine only through `EnginePort`, an async port. `EnginePort` SHALL have two adapters: `in-process`
(the `session-ledger` engine on SQLite) and `remote` (HTTP to the engine service). The setting `engine` SHALL be `local` or
`remote`, and its default SHALL be `local`. With `engine` set to `local`, the edge SHALL work with no account and no network.

#### Scenario: Default mode needs no account

- **WHEN** a daemon starts with no `engine` setting
- **THEN** it SHALL use the `in-process` adapter and SHALL NOT open a network connection to an engine

#### Scenario: Remote mode with an engine URL

- **WHEN** `engine` is `remote` and `engineUrl` is set
- **THEN** the daemon SHALL send every engine call through the `remote` adapter

#### Scenario: Remote mode with no engine URL

- **WHEN** `engine` is `remote` and `engineUrl` is not set
- **THEN** a settings change to that state SHALL answer `400001 validation`
- **AND** a daemon that starts in that state SHALL use the `in-process` adapter and SHALL log why

#### Scenario: Remote mode while signed out

- **WHEN** `engine` is `remote` and nobody is signed in
- **THEN** the daemon SHALL push nothing, and `GET /api/v1/account/` SHALL answer the state `signed-out`
- **AND** a call that needs the engine and cannot come from the cache SHALL answer `503004 engine-unreachable`

#### Scenario: Local behaviour does not change

- **WHEN** the store ports become async and `engine` is `local`
- **THEN** every existing end-to-end test SHALL pass without a change to its expected output

### Requirement: Remote mode needs session scopes

The adapter `remote` SHALL need both `sessionScopes` `on` and `sessionShare` `on` (`src/daemon/engine-wire.ts:73-74`,
`src/adapters/db/scoped-reads.ts:150`). A lane with no session id SHALL get no recap in remote mode.

#### Scenario: Remote mode with session scopes or session share off

- **WHEN** `engine` is `remote` and either `sessionScopes` or `sessionShare` is `off`
- **THEN** a lane with no session id SHALL get no recap

### Requirement: Sessions are keyed by tenant, agent kind and session id, and the edge owns the cursor

The engine SHALL key a session by `(tenant, agent kind, session id)`. Machine, pane and tab SHALL be attributes of a session
and SHALL NOT be keys. The edge SHALL own the transcript cursor, and the engine SHALL store no file path. The edge SHALL send a
chunk with `cursorBefore` and `cursorAfter`. A push SHALL be at-least-once.

#### Scenario: The next chunk is taken

- **WHEN** a push has a `cursorBefore` that is the engine's cursor
- **THEN** the engine SHALL take the chunk and move its cursor to `cursorAfter`

#### Scenario: A repeated push is applied once

- **WHEN** the edge pushes the same chunk twice, and the engine's cursor is already the chunk's `cursorAfter`
- **THEN** the engine SHALL answer the second push `202` with `isRepeat` and SHALL start no second run

#### Scenario: A push from a stale cursor

- **WHEN** a push has a `cursorBefore` that is not the engine's cursor, and a `cursorAfter` that is not the engine's cursor either
- **THEN** the engine SHALL answer `409010 stale-cursor` and SHALL report its cursor
- **AND** the edge SHALL read the transcript again from that cursor

#### Scenario: Context comes with the push

- **WHEN** the edge pushes a chunk
- **THEN** the push SHALL carry the repository name, branch, forge web base, the remote without credentials, visibility,
  language, time zone and a settings snapshot
- **AND** the engine SHALL NOT read `config.env`

#### Scenario: A chunk that is too large

- **WHEN** a chunk body is larger than 1 MiB
- **THEN** the engine SHALL answer `413002 chunk-too-large` and SHALL store nothing

#### Scenario: A body over the limit on another route

- **WHEN** a body is over 64 KiB on a route that is not the chunk route or the brief route
- **THEN** the engine SHALL answer `413001 payload-too-large`

#### Scenario: A call on an unknown or an unfollowed session

- **WHEN** a call names a session id with no session row
- **THEN** the engine SHALL answer `404008 unknown-session`
- **AND** a write on a session that was unfollowed SHALL answer `409011 session-not-followed`

#### Scenario: A change of visibility

- **WHEN** the edge repeats `POST /api/v1/sessions/` with another `visibility`
- **THEN** the engine SHALL use the new visibility to pace its runs, with no chunk

### Requirement: The edge resumes from the engine's cursor

The edge SHALL keep no outbox of chunks. After an offline time or a `409010`, the edge SHALL read `GET /api/v1/sessions/{session}/`
and SHALL read the local transcript again from the cursor that the engine reports. When the transcript file is gone, the edge
SHALL push a chunk with a note of kind `gap`.

#### Scenario: The engine returns after an offline time

- **WHEN** the engine answers again
- **THEN** the edge SHALL read the engine's cursor, read the local transcript from it and push the chunks in order

#### Scenario: The transcript file is gone

- **WHEN** the engine's cursor points into a transcript file that no longer exists
- **THEN** the edge SHALL push a chunk with a `gap` note

### Requirement: The edge redacts every free-text field before it leaves the machine

The edge SHALL redact a chunk, a brief ask, a proposal ask and a memory query before any of them leaves the machine. The
redaction SHALL use one pattern list in `packages/session-ledger` and the operator's patterns in the setting `redactPatterns`. A
match SHALL be replaced by the mark `[redacted:<rule>]`. The edge SHALL NOT send a raw transcript file.

#### Scenario: A token in a transcript

- **WHEN** a transcript entry holds a bearer token or an API key
- **THEN** the pushed chunk SHALL hold the mark `[redacted:<rule>]` in its place and SHALL NOT hold the token

#### Scenario: A secret in another field

- **WHEN** a secret is in the title, a note, a brief tail, a proposal argument or a recall query
- **THEN** the call SHALL carry the mark in its place

#### Scenario: A remote with credentials

- **WHEN** the repository's remote URL holds `user:pass@`
- **THEN** the pushed `repo.remote` SHALL hold no credential

#### Scenario: An operator pattern

- **WHEN** `redactPatterns` holds a pattern and an entry matches it
- **THEN** the entry SHALL carry the mark of that rule

#### Scenario: Size

- **WHEN** a transcript read is larger than 256 KiB
- **THEN** the pushed chunk SHALL be at most 256 KiB and SHALL have `isMore`

### Requirement: The redaction list covers secret shapes and the remote URL

The list SHALL cover secret-shaped tokens: API keys of the known providers, bearer and basic headers, private key blocks, JWTs,
`user:pass@` in URLs and long high-entropy strings. The remote URL of a repository SHALL lose its credentials.

#### Scenario: A list pattern

- **WHEN** a field holds a private key block or a JWT
- **THEN** the field SHALL carry the mark of that rule

### Requirement: Redaction covers every free-text field and a chunk has a size

The fields SHALL be `ChunkEntry.text`, `ChunkNote.text`, `Chunk.title`, `lastPrompt`, `harnessRecap`, `SessionFollow.title`,
`BriefAsk.tail` and `note`, `ProposalAsk.argument`, `text` and `why`, `RecallAsk.query` and `ReflectAsk.query`. The edge SHALL send at
most 256 KiB of redacted text per chunk and SHALL set `isMore` when the transcript has more.

#### Scenario: A field of a proposal

- **WHEN** a proposal argument holds an API key
- **THEN** the posted `argument` SHALL carry the mark in its place

### Requirement: The engine keeps recent chunk entries for the review

The engine SHALL keep the entries of each session's chunks for the days that the engine config `chunkRetentionDays` sets (default
7), and no route SHALL return them. The review of a proposal and the judge SHALL read them. The engine SHALL resolve each `TurnRef`
of a proposal to a stored entry and SHALL read its `kind`. The edge SHALL push the pending chunk before it posts a proposal.

#### Scenario: A proposal with its evidence

- **WHEN** the edge posts a proposal whose evidence is in the pending chunk
- **THEN** the edge SHALL push that chunk first, and the review SHALL read the entries the evidence names

#### Scenario: Old entries

- **WHEN** a chunk's entries are older than `chunkRetentionDays`
- **THEN** the engine SHALL delete them

### Requirement: The model jobs can use a plain endpoint backend

The `endpoint` backend SHALL implement `HarnessPort` with `fetch` and no runtime package. It SHALL support the protocols
`openai` and `anthropic`. A schema answer SHALL map to structured output. Cost SHALL come from usage tokens and a price table,
and SHALL be unknown for a model with no price. The key SHALL come from the env var that the setting `endpointKeyEnv` names.

#### Scenario: An OpenAI-compatible endpoint

- **WHEN** `backend` is `endpoint`, `endpointProtocol` is `openai` and a job asks for a schema answer
- **THEN** the backend SHALL send the schema as structured output and SHALL return the parsed answer

#### Scenario: A model with no price

- **WHEN** a job runs on a model that is not in the price table
- **THEN** the run's cost SHALL be unknown, and the run SHALL still succeed

#### Scenario: The key is not stored

- **WHEN** the backend needs a key
- **THEN** it SHALL read the env var named by `endpointKeyEnv` and SHALL NOT write the key to `config.env` or the store

### Requirement: Sign-in uses the device flow through the daemon

The daemon SHALL run the OAuth2 device flow against Authentik. The daemon SHALL be the only process that holds or writes the
refresh token, and the CLI and an agent SHALL NOT hold a token. The refresh token SHALL be kept at `<state>/auth/token.json`
with mode 0600. The daemon SHALL refresh with one call at a time and SHALL save a rotated refresh token before it uses the new
access token. The daemon SHALL obey the `interval` of the device flow and SHALL wait longer after `slow_down`.

#### Scenario: The token stays with the daemon

- **WHEN** `tab-recap login` completes
- **THEN** only the daemon SHALL have written `<state>/auth/token.json`, with mode 0600

#### Scenario: Many calls need a refresh

- **WHEN** ten calls in flight meet `401002`
- **THEN** the daemon SHALL make one refresh call and SHALL retry the ten calls with the new token

#### Scenario: A rotated refresh token

- **WHEN** a refresh answers a new refresh token
- **THEN** the daemon SHALL write it to `<state>/auth/token.json` before it uses the new access token

### Requirement: The cache and the resume state belong to one tenant

The edge SHALL key its read cache and its resume state by the `sub` of the signed-in user. On a sign-in with another `sub`, the edge
SHALL drop both and invalidate the desktop mod's `SHARED.columnCache` (`desktop/mods/tab-recap/column-cache.js`). A sign-out
followed by a sign-in with the same `sub` SHALL keep them.

#### Scenario: Another user signs in

- **WHEN** user A signs out and user B signs in on the same machine
- **THEN** the edge SHALL drop the cache and the resume state of A and invalidate `SHARED.columnCache`
- **AND** the edge SHALL NOT push anything of A with the token of B

#### Scenario: The same user signs in again

- **WHEN** user A signs out and signs in again
- **THEN** the cache and the resume state SHALL stay, and the edge SHALL resume from the engine's cursor

### Requirement: The account routes start and end a sign-in

`POST /api/v1/account/_/login/` SHALL start the flow and answer `userCode`, `verificationUri`, `expiresAt` and `text`.
`GET /api/v1/account/` SHALL answer whether the user is signed in. `DELETE /api/v1/account/` SHALL sign out and forget the refresh
token.

#### Scenario: Logging in

- **WHEN** `tab-recap login` runs
- **THEN** it SHALL call `POST /api/v1/account/_/login/` and print `text`
- **AND** the daemon SHALL poll the token endpoint until the user approves or the code expires

#### Scenario: Logging out

- **WHEN** `tab-recap logout` runs
- **THEN** the daemon SHALL delete `<state>/auth/token.json` and `GET /api/v1/account/` SHALL answer signed out

#### Scenario: An expired access token

- **WHEN** the engine answers `401002 token-expired`
- **THEN** the daemon SHALL refresh the token once and retry the call

#### Scenario: A refresh that fails

- **WHEN** the refresh token no longer works
- **THEN** the account state SHALL be `expired`, the edge SHALL push nothing and SHALL keep its cache

#### Scenario: An agent never holds a token

- **WHEN** an agent calls a memory tool in remote mode
- **THEN** the edge SHALL add the bearer token and the agent's process SHALL never see it

### Requirement: The engine checks the JWT and the bank access

The engine SHALL validate each bearer token as an RS256 JWT against the provider's JWKS and SHALL refuse a token it cannot
verify. The tenant SHALL be the token's `sub`. The engine SHALL check bank access on every recall and reflect, and SHALL answer
`403002 forbidden-bank` for a bank the caller may not use. The engine SHALL be the only client of Hindsight.

#### Scenario: A token with a bad signature

- **WHEN** a request carries a token whose signature does not verify
- **THEN** the engine SHALL answer `401001` and SHALL touch no data

#### Scenario: A bank of another tenant

- **WHEN** a caller recalls from `user-<other sub>`
- **THEN** the engine SHALL answer `403002 forbidden-bank`

#### Scenario: A project bank by group

- **WHEN** a `project` row maps a repository hash to a group, and the token's groups include that group
- **THEN** `GET /api/v1/memory/banks/` SHALL list `project-<hash>`

#### Scenario: A project bank without a row

- **WHEN** a client names a repository that has no `project` row
- **THEN** the engine SHALL NOT write or read `project-<hash>` for that client, and a recall that names the bank SHALL answer `403002`

#### Scenario: Groups missing from the access token

- **WHEN** the access token holds no `groups` claim
- **THEN** the engine SHALL read userinfo, SHALL cache the groups and SHALL use them

### Requirement: Only an admin writes the project map and deletes a tenant

`POST /api/v1/projects/`, `DELETE /api/v1/projects/{id}/` and `DELETE /api/v1/tenants/{tenant}/` SHALL need a token whose groups
hold the group that the engine config `adminGroup` names. Any other token SHALL get `403004 not-admin`. A tenant deletion SHALL
delete the tenant's engine rows and its personal bank. It SHALL delete the tenant's documents in project banks (the ones that
`memory_document` lists) only when asked.

#### Scenario: A user who is not an admin

- **WHEN** a token without the admin group calls `POST /api/v1/projects/`
- **THEN** the engine SHALL answer `403004 not-admin` and SHALL write nothing

#### Scenario: A project is added

- **WHEN** an admin posts a remote hash and a group
- **THEN** the engine SHALL write a `project` row, and a repeat of the same hash SHALL answer `409012 project-exists`

#### Scenario: A tenant is deleted and the project facts are kept

- **WHEN** an admin deletes a tenant with no request to delete project facts
- **THEN** the engine SHALL delete the tenant's rows and `user-<sub>` and SHALL keep the tenant's documents in project banks

### Requirement: Accepted long-lived facts become memories

The engine SHALL send to Hindsight only facts that the ledger accepted, in the sections `decisions` (with `why`), `rules`,
`done` and `links`, and `needs` closed as `answered`. The engine SHALL NOT send `goal`, `now`, `next` or an open `need`. The
memory feature SHALL be on only when `memory` is `on`. A fact SHALL be redacted before its memory outbox row is written.

#### Scenario: A goal is accepted

- **WHEN** the ledger accepts a `goal` or a `now` fact
- **THEN** the publisher SHALL send nothing to Hindsight

#### Scenario: Memory is off

- **WHEN** `memory` is `off` (the settings snapshot of the push says so)
- **THEN** the engine SHALL write no outbox row and SHALL call Hindsight for nothing

#### Scenario: A secret in a fact

- **WHEN** an accepted fact's text holds a token
- **THEN** the outbox row SHALL hold the mark in its place, and Hindsight SHALL never get the token

#### Scenario: Local mode with memory on

- **WHEN** `engine` is `local` and `memory` is `on`
- **THEN** the tenant SHALL be `local`, the personal bank SHALL be `user-local`, and the memory tools SHALL call the in-process memory port with no token

### Requirement: One Hindsight document per fact

The engine SHALL write one Hindsight document per fact, with `document_id` equal to the fact id and `update_mode` `replace`. The
document SHALL carry the tags `tenant`, `repo`, `branch`, `kind`, `agent`, `session` and `machine`. The `metadata` SHALL be a
string-to-string map with one key, `ref`, that holds a JSON string of at most 2 KB. The engine SHALL write the banks that hold the
fact into `memory_document`. The publisher SHALL retain with `async: false`.

#### Scenario: A decision is accepted

- **WHEN** the ledger accepts a `decisions` fact with a `why`
- **THEN** the publisher SHALL retain a document whose id is the fact id and whose content holds the text and the `why`

#### Scenario: A retry does not duplicate

- **WHEN** the publisher retains the same fact twice
- **THEN** Hindsight SHALL hold one document for that fact id

#### Scenario: A fact closes as wrong

- **WHEN** a fact closes as `wrong`, `superseded`, `merged` or `rewritten`
- **THEN** the publisher SHALL delete the document with that fact id from every bank that `memory_document` lists for it

#### Scenario: A fact accepted and then closed

- **WHEN** a fact is accepted and then closed as `wrong` before its retain ran
- **THEN** the outbox SHALL hold one live row for the fact and bank, with the delete as its intent
- **AND** the document SHALL NOT exist in Hindsight afterwards

#### Scenario: A fact closes as done

- **WHEN** a fact closes as `done` or `answered`
- **THEN** the publisher SHALL keep its memory

#### Scenario: A fact text changes

- **WHEN** an accepted fact's text is updated
- **THEN** the publisher SHALL retain it again with the same document id

### Requirement: The memory outbox is written with the ledger change

The engine SHALL write a memory outbox row in the same transaction as the ledger change that caused it. There SHALL be one live row
per `(fact, bank)`, and the newest intent SHALL win. A publisher SHALL drain the outbox and SHALL be idempotent by fact id. A
Hindsight outage SHALL NOT fail or delay a ledger change.

#### Scenario: Hindsight is down

- **WHEN** a fact is accepted while Hindsight does not answer
- **THEN** the ledger change SHALL commit, the outbox row SHALL stay, and the publisher SHALL retry later

#### Scenario: A retry waits longer

- **WHEN** a retain fails
- **THEN** the publisher SHALL retry after 2 s, and each next wait SHALL double up to 5 min

#### Scenario: A row that never succeeds

- **WHEN** a row fails 20 times
- **THEN** its state SHALL be `failed`, and health and `Session.outbox` SHALL count it

#### Scenario: The transaction rolls back

- **WHEN** a ledger change rolls back
- **THEN** no outbox row for it SHALL exist

#### Scenario: Two publishers

- **WHEN** two publishers run
- **THEN** one row SHALL have one publisher at a time

### Requirement: Banks follow the tenant and the project map

The engine SHALL write a fact to the personal bank `user-<sub>` always. The engine SHALL write it to `project-<repo hash>` only when
a `project` row exists for the hash and the token's groups include the row's group. The repo hash SHALL be the first 16 hex
characters of the SHA-256 of the normalised git remote URL. A repo with no remote SHALL have no project bank. Version 1 SHALL
have no team banks. In local mode the tenant SHALL be `local` and the project banks SHALL be by hash with no check.

#### Scenario: A repo with a remote and a project row

- **WHEN** a fact comes from a session in a repo with a remote, a `project` row maps its hash to a group, and the tenant is in the group
- **THEN** the fact SHALL go to `user-<sub>` and to `project-<hash>`

#### Scenario: A repo with a remote and no project row

- **WHEN** a fact comes from a repo with a remote and no `project` row
- **THEN** the fact SHALL go to `user-<sub>` only

#### Scenario: A repo with no remote

- **WHEN** a fact comes from a repo with no remote
- **THEN** the fact SHALL go to `user-<sub>` only

#### Scenario: Several banks in a recall

- **WHEN** a recall names two banks
- **THEN** the engine SHALL call Hindsight for each bank and SHALL merge the memories by score

### Requirement: A recalled memory is never evidence

A proposal reviewer and a writer gate SHALL refuse a fact whose only support is a memory tool result. A reader SHALL mark an
entry as `kind: memory` when it is the result of a tool call whose name ends with `memory_recall` or `memory_reflect`. A recalled
memory shown to an agent SHALL carry its source (fact id, date, repo) and the words "may be stale".

#### Scenario: A fact supported only by a memory

- **WHEN** an agent proposes a fact whose only evidence is a `memory_recall` result
- **THEN** the reviewer SHALL reject the proposal

#### Scenario: A fact supported by a memory and a turn

- **WHEN** a proposal cites a memory result and a user turn in the transcript
- **THEN** the reviewer SHALL judge it on the user turn

#### Scenario: A marker in a transcript

- **WHEN** recalled text that the engine put into a restore text or a brief is wrapped as `<memory ref="<fact id>">…</memory>`
- **THEN** every reader SHALL map a marked span to `kind: memory`

#### Scenario: A memory in a restore text

- **WHEN** the harness echoes a restore text that holds a marked memory, and the next chunk carries it
- **THEN** the reader SHALL map the marked span to `kind: memory`, and it SHALL NOT count as evidence

#### Scenario: An agent repeats a memory in its own words

- **WHEN** a chunk holds a memory entry and an assistant message that restates it, and no user turn supports it
- **THEN** the reviewer SHALL NOT accept a fact on that assistant text

#### Scenario: Each registered reader finds a memory result

- **WHEN** any registered transcript reader (currently `claude`, `codex`, `opencode` once `opencode/parts.ts` emits tool results, and the planned `antigravity` JSONL reader) reads a result of a tool whose name ends with `memory_recall` or `memory_reflect`
- **THEN** each SHALL mark it `kind: memory`

#### Scenario: A wrong fact stops coming back

- **WHEN** a fact closes as `wrong`
- **THEN** a later recall SHALL NOT return it

### Requirement: A new fact needs support that is not a memory

A new fact SHALL need support from a user turn or a tool result that is not a memory. Assistant text alone SHALL NOT support it when
a memory entry is in the same chunk.

#### Scenario: Support from a user turn

- **WHEN** a chunk holds a memory entry and a user turn that states the fact
- **THEN** the reviewer SHALL accept the fact on the user turn

### Requirement: The edge keeps a read cache

When `engine` is `remote`, the edge SHALL keep a read cache of the recap per scope, the open facts per session and the facts closed
inside the hook feed's window. The engine's event stream SHALL feed the cache: after an event the edge SHALL read the resource
again and write the cache. The column render, the Desktop publisher, the hook feed and the restore SHALL read the cache. The edge
SHALL NOT drop a pending proposal when it starts.

#### Scenario: The engine is away

- **WHEN** the engine does not answer
- **THEN** the column SHALL show the last cached recap and the words "engine offline"

#### Scenario: A hook feed with the engine slow

- **WHEN** a `UserPromptSubmit` hook asks for the feed and the engine does not answer
- **THEN** the hook SHALL answer from the cache, or fail open, within the daemon's deadline of 1.5 s

#### Scenario: The agent tools

- **WHEN** an agent tool lists facts, and later submits a proposal
- **THEN** `list` SHALL read the cache and `submit` SHALL go to the engine

#### Scenario: A restore after `/clear` with no earlier compaction

- **WHEN** a session restarts after `/clear` and was never compacted
- **THEN** the edge SHALL render the restore text from the cached open facts

#### Scenario: An answer that cannot come from the cache

- **WHEN** a call needs the engine, such as a handoff, and the engine is unreachable
- **THEN** the daemon SHALL answer `503004 engine-unreachable`

#### Scenario: An edge restart

- **WHEN** the edge restarts while a proposal is pending at the engine
- **THEN** the proposal SHALL stay pending, and the edge SHALL read its verdict from the engine

#### Scenario: The engine's rate limit

- **WHEN** the engine answers `429002 rate-limited` with `Retry-After`
- **THEN** the edge SHALL wait that long before it pushes again

### Requirement: Events are ordered by commit

The engine SHALL take the `seq` of an event from a counter row per tenant, updated in the same transaction as the event. A held
`GET /api/v1/events/` on one replica SHALL wake when another replica writes an event for that tenant.

#### Scenario: Two writers in parallel

- **WHEN** two transactions of one tenant write events at once
- **THEN** a reader that has seen the higher `seq` SHALL NOT miss the lower one

#### Scenario: A write on another replica

- **WHEN** a replica holds a `GET /api/v1/events/` and another replica commits an event for the tenant
- **THEN** the held call SHALL answer with that event

### Requirement: One job runs per scope

The engine SHALL run at most one job per scope. Recap jobs and review jobs SHALL share that queue key. A write of a recap SHALL
check `Recap.version` and SHALL fold again when it changed. Debounce and pacing SHALL be a `runAfter` time on the queue row. Ledger
writes SHALL take `pg_advisory_xact_lock`.

#### Scenario: A review while a recap runs

- **WHEN** a review job is queued for a scope that has a running recap job
- **THEN** the review SHALL wait until the recap job ends

#### Scenario: The recap changed under a run

- **WHEN** a review accepts a proposal between a recap run's read and its write
- **THEN** the write SHALL see a newer `Recap.version` and SHALL fold again

### Requirement: Agents get memory tools through the relay

The edge SHALL offer the tools `memory_recall` and `memory_reflect` next to the `recap_*` tools, through the agent-tools relay
on `hooks.sock`. In remote mode the edge SHALL send each call to the engine with the bearer token. In local mode the edge SHALL
call the in-process memory port, with no route and no token. Hindsight's own MCP server SHALL NOT be exposed to agents. The tools
SHALL be on only when `memory` is `on`.

#### Scenario: An agent recalls

- **WHEN** an agent calls `memory_recall` with a query in remote mode
- **THEN** the call SHALL go relay, `hooks.sock`, edge, `POST /api/v1/memory/_/recall/` and answer memories with their sources

#### Scenario: A forbidden bank

- **WHEN** an agent asks for a bank it may not use
- **THEN** the tool SHALL answer `403002 forbidden-bank` as a tool error

#### Scenario: Memory is unavailable

- **WHEN** Hindsight does not answer
- **THEN** the engine SHALL answer `503005 memory-unavailable` and the tool SHALL return that as a tool error

#### Scenario: Memory is off

- **WHEN** `memory` is `off`
- **THEN** the relay SHALL NOT list the memory tools

### Requirement: A memory call reaches the engine's jobs for a brief

The engine's job runner SHALL recall from the project bank and the current repository tag when it writes a compaction brief or a
handoff, and SHALL wrap the recalled text in the memory marker.

#### Scenario: A brief with memories

- **WHEN** a brief job runs with `isRecallOn` and a project bank exists
- **THEN** the brief SHALL hold the recalled text inside `<memory ref="…">` spans, and `Brief.memories` SHALL list them
