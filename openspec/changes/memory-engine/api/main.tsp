import "@typespec/http";
import "@typespec/openapi";

using Http;
using OpenAPI;

/**
 * The API of the tab-recap engine service. The engine holds the ledger (facts, runs, proposals), runs the model jobs, reviews
 * proposals, writes the recap and restore text, and feeds and reads the memory banks. It serves many machines and many users.
 * The edge (today's daemon, one per machine) is its only client. The CLIs, the herdr-app mod and the agent tools reach the
 * engine through the edge, which adds the bearer token. This contract is the `remote` adapter of the edge's `EnginePort`.
 *
 * It is a second contract. It follows the conventions of the local `daemon-api` and does not replace it. Each endpoint names
 * its client in **Used by**.
 *
 * ## Listeners
 *
 * | Listener | Clients | Auth |
 * | --- | --- | --- |
 * | `https://<engine host>` (Ingress with TLS, role `api`, N replicas) | Edge daemons. Later the herdr-app mod and the web UI. | `Authorization: Bearer <JWT>`. `GET /api/v1/health/` needs no token. |
 *
 * There is no unix socket and no loopback port. The `api` role is stateless. The `jobs` role and the `publisher` role serve no
 * route.
 *
 * ## Keys
 *
 * - A session is keyed by `(tenant, agent kind, session id)`. The tenant is the `sub` claim of the token. The agent kind is
 *   a value that `POST /api/v1/sessions/` sets. The path carries only the session id: a harness's session id is unique for
 *   a tenant, and the agent kind cannot change after the first follow. Machine, pane and tab are attributes, never keys.
 * - The edge owns the transcript cursor. The engine stores no file path. A cursor is an opaque string to the engine.
 * - A client never sends a tenant. The engine takes it from the token, and every query is scoped to it.
 *
 * ## Conventions
 *
 * The conventions are those of `daemon-api`.
 *
 * | Kind | Pattern | Example |
 * | --- | --- | --- |
 * | Collection | `/api/v1/{collection}/` | `POST /api/v1/sessions/{session}/proposals/` |
 * | Item | `/api/v1/{collection}/{id}/` | `GET /api/v1/briefs/{id}/` |
 * | Sub-resource | `/api/v1/{collection}/{id}/{sub}/` | `GET /api/v1/sessions/{session}/recap/` |
 * | Action | `/api/v1/{collection}/{id}/_/{verb}/` or `/api/v1/{collection}/_/{verb}/` | `POST /api/v1/memory/_/recall/` |
 * | Singleton | `/api/v1/{name}/` | `GET /api/v1/me/` |
 *
 * - Every path ends with `/`. Collections are plural nouns in kebab-case. An action is a verb in kebab-case after `_/`.
 * - `GET` reads and changes nothing. `POST` on a collection starts an item (`202` with it). `DELETE` ends a thing that a
 *   client made (`204`). `POST` on `_/{verb}/` does something that is not a field change.
 * - `PUT` is not used, as in `daemon-api`. Following a session is `POST /api/v1/sessions/` with the client's session id in the
 *   body. A repeat is safe: it answers `200` with the session that exists, `201` with a new one.
 * - A list is always an object: `{"results": [...]}`. Field names are camelCase. A boolean starts with `is`. A time is
 *   milliseconds since the epoch, in a field that ends with `At`. Free text goes in the body, never in the query string.
 * - A response that a CLI prints has a `text` field in the language that the caller set in its settings snapshot.
 * - No path, field name or error code names a harness or an agent kind. A kind is only a value.
 *
 * ## Errors
 *
 * Every error answers `{"code", "error", "message", "detail"}`, as in `daemon-api`. `code` is the HTTP status times 1000
 * plus a case number. A client branches on `code` or `error`, never on `message`. The engine reuses the case numbers of
 * `daemon-api` where the case is the same.
 *
 * The codes that no operation lists, because any request can get them:
 *
 * | Code | Error | When |
 * | --- | --- | --- |
 * | `401001` | `unauthorized` | No bearer token, or a token that fails the check (signature, issuer, audience, `nbf`). |
 * | `401002` | `token-expired` | The token is good but past `exp`. The edge refreshes it and repeats the call. |
 * | `403003` | `missing-scope` | The token has no `recap` scope. |
 * | `404001` | `not-found` | No route has this path. |
 * | `405001` | `method-not-allowed` | The route has no handler for this method. |
 * | `413001` | `payload-too-large` | The body is over its limit: 64 KiB on every route but the chunk route and the brief route, 512 KiB on the brief route. The same case and number as in `daemon-api`. |
 * | `415001` | `unsupported-media-type` | The body is not JSON. |
 * | `429002` | `rate-limited` | The tenant is over its rate. `Retry-After` says when to come back. |
 * | `500001` | `internal` | Anything that is not a refusal. The engine logs it with the request id. |
 * | `503001` | `unavailable` | The engine cannot take the call now: its database is down or the pod is stopping. The edge keeps its place by its resume state and pushes again later. |
 * | `503005` | `memory-unavailable` | A call needs Hindsight and it does not answer. Only memory routes and the memory tools get it. |
 *
 * ## Headers
 *
 * | Header | Direction | Meaning |
 * | --- | --- | --- |
 * | `Authorization` | request | `Bearer <JWT>`. Every route but `GET /api/v1/health/`. |
 * | `X-Request-Id` | both | The engine makes one when the client sends none, and always sends it back. |
 * | `Idempotency-Key` | request | On a `POST` that starts work. A repeat within 10 minutes gets the first answer and starts nothing. |
 * | `Retry-After` | response | Seconds. On `429002` and `503001`. |
 * | `Cache-Control: no-store` | response | On every answer. |
 *
 * ## Authentication
 *
 * The engine checks an RS256 JWT of Authentik against the provider's JWKS (`/application/o/<slug>/jwks/`). The provider MUST
 * have a signing key, or its tokens are HS256 and have no public keys. The engine checks `iss`, `aud`, `exp`, `nbf` and the
 * scope `recap`. `sub` is the tenant. `groups` give the project banks, through the engine's `project` table. When the access
 * token has no `groups`, the engine reads Authentik's userinfo once and caches the answer for the token's life. The claims
 * `sub`, `aud`, the `recap` scope claim and `groups` are probed against the real instance before the sign-in step ships. The
 * routes under `/api/v1/projects/` and `/api/v1/tenants/` need a token whose `groups` hold the group of the engine config
 * `adminGroup` (`403004 not-admin`). No route takes a secret in the query string. A token never goes into a log.
 *
 * ## Middleware chain
 *
 * 1. **Request id.** Read or make `X-Request-Id`.
 * 2. **Access log.** The method, the path, the status, the time, the request id and the tenant. Never a body or a token.
 * 3. **Token.** Check the bearer token (`401001`, `401002`, `403003`), except on `GET /api/v1/health/`.
 * 4. **Rate.** Count the tenant's calls (`429002`).
 * 5. **Body.** JSON only (`415001`), at most 64 KiB (`413001`), 512 KiB on the brief route (`413001`) or 1 MiB on the chunk route
 *    (`413002 chunk-too-large`), and it must parse (`400002`).
 * 6. **Idempotency.** For a `POST` with a key, answer a repeat from the store.
 * 7. **Handler.** Check the body (`400001` with `detail`), then call one engine command. A write takes
 *    `pg_advisory_xact_lock` for its scope, so a pooler in transaction mode is safe. The engine runs at most one job per
 *    scope: recap and review jobs share one queue key (`FOR UPDATE SKIP LOCKED`), debounce and pacing are a `runAfter` time on
 *    the queue row, and a recap write checks `Recap.version` and folds again when it changed.
 * 8. **Error mapper.** Each refusal gets the error shape. Anything else gets `500001` and is logged with the request id.
 *
 * ## Pushing chunks
 *
 * The edge reads the transcript, redacts every free-text field (see "Redaction"), and pushes a chunk of at most 256 KiB of text
 * with `cursorBefore` and `cursorAfter`. It sets `isMore` when the transcript has more. An entry over the limit is clipped by
 * the edge and marked `[clipped]`. The engine refuses a body over 1 MiB (`413002`) and alone trims what the writer sees
 * (60 000 characters). Push is at-least-once:
 *
 * - `cursorBefore` is the engine's cursor: the engine takes the chunk (`202`) and moves its cursor to `cursorAfter`.
 * - The engine's cursor is already `cursorAfter`: this is a repeat. The engine answers `202` again with `isRepeat: true`.
 * - Anything else, a repeat of an older chunk included: `409010 stale-cursor`. The edge reads `GET /api/v1/sessions/{session}/`,
 *   takes `cursor`, reads its local transcript again from there and pushes. A chunk the engine already holds is never added
 *   twice.
 * - `cursorBefore: null` is the first push of a session.
 *
 * There is no chunk outbox. After an offline time the edge resumes the same way. When the transcript file is gone, the edge
 * pushes a chunk with a note of kind `gap`. The edge pushes the pending chunk before it posts a proposal. The engine keeps the
 * entries of each session's chunks for `chunkRetentionDays` (default 7) for the review and the judge. No route returns them.
 *
 * The engine never gets raw transcript files. Entries of kind `memory` are recalled memories that an agent saw. They are not
 * evidence (see "Loop guard").
 *
 * ## Redaction
 *
 * The edge redacts before anything leaves the machine. One pattern list lives in `packages/session-ledger` (secret-shaped
 * tokens: API keys of the known providers, bearer and basic headers, private key blocks, JWTs, `user:pass@` in URLs, long
 * high-entropy strings) next to the operator's setting `redactPatterns`. A match becomes `[redacted:<rule>]`. The fields:
 * `ChunkEntry.text`, `ChunkNote.text`, `Chunk.title`, `lastPrompt`, `harnessRecap`, `SessionFollow.title`, `BriefAsk.tail` and
 * `note`, `ProposalAsk.argument`, `text` and `why`, `RecallAsk.query` and `ReflectAsk.query`. `RepoInfo.remote` loses its
 * credentials. The engine runs the same redaction on a fact before the fact's memory outbox row is written.
 *
 * ## Loop guard
 *
 * A recalled memory is not evidence. A reader marks an entry as `kind: "memory"` when it is the result of a tool call whose
 * name ends with `memory_recall` or `memory_reflect`; all readers use that one rule. Recalled text that the engine puts into
 * a restore text or a brief is wrapped as `<memory ref="<fact id>">…</memory>`, and every reader maps a marked span in the
 * transcript to `kind: "memory"`. The proposal reviewer and the writer gates refuse a fact whose only support is such an
 * entry. A new fact needs support from a user turn or from a tool result that is not a memory: assistant text alone does not
 * support it when a memory entry is in the same chunk. The engine resolves each `TurnRef` of a proposal to a stored entry and
 * reads its `kind`. A memory that the engine gives out always has a `staleNote`.
 *
 * ## Held requests
 *
 * `GET /api/v1/events/` and `GET /api/v1/briefs/{id}/` are held for at most 28 s, and `GET /api/v1/proposals/{id}/` for at
 * most 45 s. The Ingress and the pod set their idle timeout above 45 s, so a held request is never closed first.
 *
 * ## How the API grows
 *
 * The rule is the one of `daemon-api`: inside `/api/v1/` a change only adds an endpoint, an optional field, an optional query
 * parameter, an event topic or an error code. `GET /api/v1/health/` lists the route groups in `features`, so the edge checks
 * for a group, not a version. A breaking change gets `/api/v2/`, served next to `/api/v1/` for at least one release.
 */
@service(#{ title: "tab-recap engine API" })
@info(#{ version: "v1 (design)" })
@server(
  "https://{host}",
  "The engine's Ingress. Used by the edge daemons.",
  { host: string = "recap-engine.example.test" }
)
@useAuth(BearerAuth)
namespace TabRecapEngine;

// ═════════════════════════════ shared ═════════════════════════════

/** The id that the agent gave the session. It is unique for a tenant, so a path with only the session id is not ambiguous. */
scalar SessionId extends string;
scalar Uuid7 extends string;

/** Milliseconds since the epoch. */
scalar Millis extends int64;

/** The item's own path, for example `/api/v1/briefs/0193…/`. It answers `GET`. */
scalar ItemUrl extends string;

/**
 * A place in a transcript. The edge makes it and the engine only stores and compares it. At most 512 characters.
 */
scalar Cursor extends string;

/** The id of a fact in the ledger. It is also the `document_id` of its memory. */
scalar FactId extends string;

/** A memory bank: `user-<sub>` or `project-<hash>`. There are no team banks in version 1. */
scalar BankId extends string;

/** Every error. `code` and `error` name the same case. */
@error
model ApiError {
  /** The HTTP status times 1000, plus the case number. */
  code: int32;

  /** The case as a stable word. */
  error: string;

  /** Text for people. A client does not parse it. */
  message: string;

  /** For `400001`: a map from each bad field to its messages. Otherwise optional text. */
  detail?: Record<string[]> | string;
}

@doc("400001 validation (with `detail`), 400002 bad-request.")
model BadRequest {
  @statusCode status: 400;
  @body body: ApiError;
}
@doc("401002 token-expired. The other 401 case, `401001 unauthorized`, is listed in the namespace doc.")
model TokenExpired {
  @statusCode status: 401;
  @body body: ApiError;
}
@doc("403002 forbidden-bank (the token's tenant may not use a bank that the call names), 403004 not-admin (the token's groups do not hold the admin group).")
model Forbidden {
  @statusCode status: 403;
  @body body: ApiError;
}
@doc("404008 unknown-session (the id has no session row), 404009 unknown-brief, 404010 unknown-proposal, 404011 unknown-fact, 404012 unknown-project.")
model NotFound {
  @statusCode status: 404;
  @body body: ApiError;
}
@doc("409009 idempotency-key-reused, 409010 stale-cursor, 409002 not-open (the proposal names a fact that is closed), 409011 session-not-followed (a write on a session that was unfollowed), 409012 project-exists.")
model Conflict {
  @statusCode status: 409;
  @body body: ApiError;
}
@doc("413002 chunk-too-large (a chunk body is over 1 MiB). 413001 payload-too-large (any other body over its limit, 512 KiB on the brief route) is listed in the namespace doc.")
model TooLarge {
  @statusCode status: 413;
  @body body: ApiError;
}
@doc("503005 memory-unavailable (a call needs Hindsight and it does not answer). The other 503 cases are listed in the namespace doc.")
model MemoryUnavailable {
  @statusCode status: 503;
  @body body: ApiError;
}

model RequestId {
  @header("X-Request-Id") requestId?: string;
}

model IdempotencyKey {
  @header("Idempotency-Key") idempotencyKey?: string;
}

/** Every list. More fields come only next to `results`. */
model ListOf<T> {
  results: T[];
}

/** Waits for a change. The route says the longest wait. */
model WaitQuery {
  @query wait?: int32;
}

model Created<T> {
  @statusCode status: 201;
  @body body: T;
}

model Accepted<T> {
  @statusCode status: 202;
  @body body: T;
}

/** The sections of a recap. The ledger holds a fact in exactly one of them. */
union Section {
  "goal",
  "now",
  "needs",
  "done",
  "decisions",
  "next",
  "links",
  "rules",
}

// ═════════════════════════════ models: session ═════════════════════════════

/** The forge page base of a repository, for links. */
model WebBase {
  /** For example `https://git.example.test/group/project`. */
  base: string;

  /** The forge, as a value (`gitlab`, `github`, …). */
  forge: string;
}

/** Where the session runs, as the edge sees it. Everything here comes from the edge. The engine cannot know it. */
model RepoInfo {
  /** The repository's name only, never its path. `null` outside a repository. */
  name: string | null;

  /** The remote URL, normalised by the edge, with its credentials removed. The engine hashes it into the project bank key. `null` when there is no remote, and then the session gets no project bank. */
  remote: string | null;

  /** `null` on a detached head or outside a repository. */
  branch: string | null;

  /** `null` when the forge is unknown. */
  web: WebBase | null;
}

/** Follow a session, or change what the engine knows about it. A repeat with the same body changes nothing. */
model SessionFollow {
  /** The harness's session id. It names the session in every later path. */
  id: SessionId;

  /** The agent kind, as a value. It is part of the key. It cannot change after the first follow (`400001`). */
  agent: string;

  /** The machine's name. Memories carry it as a tag. */
  machine: string;

  /** A hash of the working directory. The path stays on the machine. */
  cwdHash: string;

  repo: RepoInfo;

  /** The session title that the transcript gives, when it has one. Redacted. */
  title?: string;

  /** `shown`: someone looks at this session's recap. `hidden`: nobody does. A repeat that changes it updates the engine with no chunk. Left out: unchanged, and `hidden` for a new session. */
  visibility?: "shown" | "hidden";
}

model Session {
  /** The session id, the same as the path. */
  id: SessionId;

  url: ItemUrl;
  agent: string;
  machine: string;
  cwdHash: string;
  repo: RepoInfo;
  title: string | null;

  /** The engine's cursor: where the last accepted chunk ended. `null` before the first chunk. The edge resumes from here. */
  cursor: Cursor | null;

  followedAt: Millis;

  /** The time of the last accepted chunk. */
  chunkAt: Millis | null;

  /** The time of the newest recap. `null` before the first one. */
  recapAt: Millis | null;

  /** How many memories of this session wait in the memory outbox. */
  outbox: int32;

  /** How many memories of this session are `failed` in the memory outbox (20 attempts used). */
  outboxFailed: int32;
}

// ═════════════════════════════ models: chunk ═════════════════════════════

/** One entry of the transcript, redacted. */
model ChunkEntry {
  role: "user" | "assistant" | "tool" | "system";

  /** Redacted text. The edge replaces secret patterns with `[redacted:<rule>]` before it sends. A marked `<memory ref="…">` span makes the entry `kind: "memory"`. */
  text: string;

  at: Millis;

  /**
   * `message`: ordinary talk. `tool-use` and `tool-result`: a tool call and its result. `note`: a note of the harness. `memory`:
   * the result of a tool call whose name ends with `memory_recall` or `memory_reflect`, or text inside a `<memory ref="…">`
   * marker. A `memory` entry is context and never evidence.
   */
  kind: "message" | "tool-use" | "tool-result" | "note" | "memory";

  /** A short label of the tool or of the note, when there is one. */
  what?: string;
}

/** A note that the harness wrote into the transcript, for example a compaction note. The edge clips and redacts it before it sends. `gap`: the transcript file is gone and the edge could not read from the engine's cursor. */
model ChunkNote {
  kind: "away" | "compaction" | "gap";
  at: Millis;
  text: string;
}

/** A mark in the transcript: the agent compacted, or the compaction failed. */
model ChunkMark {
  kind: "compacted" | "failed";
  at: Millis;
  tokensBefore: int32 | null;
  tokensAfter: int32 | null;
}

/** The settings that change one call. The edge reads them at the push and the engine uses them for this chunk only. */
model SettingsSnapshot {
  /** The language of the recap text, for example `es`. */
  language: string;

  /** An IANA time zone, for example `Europe/Madrid`. The engine writes dates in it. */
  timeZone: string;

  /** `true` when the `memory` setting of this machine is on. The engine writes no memory outbox row for a push whose snapshot says `false`. */
  isMemoryOn: boolean;

  /** The setting `keepInput`, as the edge has it. Left out: the engine's default. */
  keepInput?: string;

  /** How many closed and old facts the writer sees. Left out: the engine's default. */
  writerView?: string;

  /** The pipeline preset. Left out: the engine's default. */
  pipeline?: string;

  /** How strict a close must be about its evidence. Left out: the engine's default. */
  closeEvidence?: string;

  /** The wait between recaps, in seconds. Left out: the engine's default. */
  debounce?: int32;

  /** The pacing preset. Left out: the engine's default. */
  pacing?: string;
}

/** One redacted slice of a session's transcript: at most 256 KiB of text. */
model Chunk {
  /** The engine's cursor that this chunk continues. `null` for the first chunk. */
  cursorBefore: Cursor | null;

  /** Where this chunk ends. The edge saves it as its resume state when the engine answers `202`. */
  cursorAfter: Cursor;

  /** `shown`: someone looks at this session's recap. `hidden`: nobody does, and the engine paces its runs. */
  visibility: "shown" | "hidden";

  /** The entries, oldest first. The engine keeps them for `chunkRetentionDays` and trims what the writer sees. */
  entries: ChunkEntry[];
  notes: ChunkNote[];
  marks: ChunkMark[];

  title?: string;
  lastPrompt?: string;
  harnessRecap?: string;

  /** `true` when the transcript has more after `cursorAfter` (the edge's 256 KiB rule). The edge pushes the next chunk at once. */
  isMore: boolean;

  repo: RepoInfo;
  settings: SettingsSnapshot;
}

model ChunkAccepted {
  session: SessionId;

  /** The engine's cursor after this call. The same as `cursorAfter`. */
  cursor: Cursor;

  /** `true` when the engine already held this chunk. Nothing was added. */
  isRepeat: boolean;

  /** `true` when the chunk made the engine queue a recap run. */
  isQueued: boolean;
}

model TurnEnded {
  /** Why the turn ended. */
  cause: "stop" | "idle" | "interrupt" | "error";

  /** `blocked`: the agent waits for the operator. The engine then writes the `needs` that say so. */
  attention: "none" | "blocked";

  at: Millis;
  settings: SettingsSnapshot;
}

model SessionStarted {
  /** Why the agent started a session. */
  cause: "startup" | "clear" | "resume" | "compact";

  /** The session that this one continues, for `clear` and `resume`. The engine carries the open facts from it. */
  previous?: SessionId;

  at: Millis;
  settings: SettingsSnapshot;
}

model SessionCarried {
  session: SessionId;

  /** `true` when open facts came from `previous`. */
  isCarried: boolean;

  /** The number of open facts that came across. */
  count: int32;
}

model SessionCompacted {
  at: Millis;
  tokensBefore?: int32;
  tokensAfter?: int32;

  /** The brief that guided the compaction, when there was one. */
  brief?: Uuid7;

  settings: SettingsSnapshot;
}

/**
 * The text that the edge types after a compaction. After `/clear` the edge renders the text itself from its cached open facts,
 * so no route gives it. Recalled memories in the text are wrapped as `<memory ref="<fact id>">…</memory>`.
 */
model Restore {
  session: SessionId;
  text: string;

  /** The facts that the text is made of. */
  facts: FactId[];

  /** `true` when memories of the project bank went into the text, inside the marker. */
  isRecalled: boolean;

  createdAt: Millis;
}

// ═════════════════════════════ models: ledger ═════════════════════════════

/** A reference to a turn that supports a fact. The engine stores no path. It resolves the reference to a stored entry of a chunk (kept for `chunkRetentionDays`) and reads that entry's `kind`. */
model TurnRef {
  at: Millis;
  cursor: Cursor;
}

model Fact {
  id: FactId;
  session: SessionId;
  section: Section;
  text: string;

  /** Needed in `decisions`. */
  why: string | null;

  ref: string | null;
  agent: string | null;
  anchor: string | null;

  state: "open" | "closed";

  /** Set when `state` is `closed`: `done`, `wrong`, `superseded`, `answered`, `merged` or `rewritten`. */
  closedWhy: string | null;

  firstAt: Millis;
  lastAt: Millis;
  closedAt: Millis | null;

  /** The language the fact is written in. */
  language: string;

  /** The run that made the fact. */
  bornRun: Uuid7;

  /** The turns that support it. */
  evidence: TurnRef[];

  /** `true` when the fact has a memory in Hindsight. A fact that is not long-lived never has one. */
  isRemembered: boolean;
}

/** One fact as the history gives it: the facts of the session that closed, newest first. */
model HistoryFact {
  id: FactId;
  section: Section;
  text: string;
  why: string | null;
  closedWhy: string;
  firstAt: Millis;
  closedAt: Millis;
  bornRun: Uuid7;
}

/** The recap document. The edge's cache holds it and the column renders it. */
model Recap {
  session: SessionId;
  url: ItemUrl;

  /** Grows by one at each change of the recap. The edge drops an older document. */
  version: int64;

  title: string | null;
  language: string;

  goal: Fact[];
  now: Fact[];
  needs: Fact[];
  done: Fact[];
  decisions: Fact[];
  next: Fact[];
  links: Fact[];
  rules: Fact[];

  /** The recap as plain text in `language`, for a CLI. */
  text: string;

  updatedAt: Millis;

  /** `true` when the engine has a newer chunk that no run has read yet. */
  isBehind: boolean;
}

// ═════════════════════════════ models: briefs and proposals ═════════════════════════════

/** The material for a compaction brief that only the edge has. The engine adds the ledger and memories. */
model BriefAsk {
  /** At most 280 characters. Redacted. */
  note?: string;

  /** The recent transcript, redacted. At most 256 KiB of text. */
  tail: ChunkEntry[];

  /** The time of the last break in the session. Anything before it is old. */
  lastBreakAt?: Millis;

  repo: RepoInfo;
  settings: SettingsSnapshot;

  /** `true`: add memories of the project bank to the brief. Left out: `true` when the memory setting is on. */
  isRecallOn?: boolean;
}

model Brief {
  id: Uuid7;
  url: ItemUrl;
  session: SessionId;
  state: "queued" | "running" | "ready" | "failed";

  /** The brief, in the caller's language. Recalled memories in it are wrapped as `<memory ref="<fact id>">…</memory>`. `null` until `ready`. */
  text: string | null;

  /** Memories that went into the brief. */
  memories: Memory[];

  /** The reason of a `failed` state. */
  reason: string | null;

  createdAt: Millis;
  updatedAt: Millis;
}

/** What an agent asks for. The edge fills `session` from the path and never trusts the agent for it. */
model ProposalAsk {
  kind: "close" | "add";

  /** The fact to close. Needed for `close`. */
  factId?: FactId;

  /** For `close`: why. `done`, `wrong`, `superseded` or `answered`. */
  closedWhy?: string;

  /** For `add`: the section, the text and the why. */
  section?: Section;
  text?: string;
  why?: string;

  /** The task key, when the fact belongs to one. */
  task?: string;

  /** The agent's argument, in its own words. The reviewer reads it. Redacted. */
  argument: string;

  /** The turns that support the proposal. The edge pushes the pending chunk first, so the engine can resolve them. A proposal whose only support is a `memory` entry is refused. */
  evidence?: TurnRef[];

  settings: SettingsSnapshot;
}

model Proposal {
  id: Uuid7;
  url: ItemUrl;
  session: SessionId;
  kind: "close" | "add";
  factId: FactId | null;

  /** The review's answer. `asked`: the reviewer asked a question, see `reason`, and the agent may reply with a new proposal whose `parent` is this one. */
  verdict: "pending" | "accepted" | "rejected" | "asked";

  reason: string | null;

  /** The fact that the proposal made or changed, when accepted. */
  appliedFact: FactId | null;

  /** The earlier proposal that this one answers. `null` for the first. */
  parent: Uuid7 | null;

  round: int32;
  createdAt: Millis;
  decidedAt: Millis | null;

  /** The words for the agent, in its language. */
  text: string | null;
}

// ═════════════════════════════ models: events ═════════════════════════════

union EventTopic {
  "recap",
  "facts",
  "proposals",
  "memory",
}

/** An event says what changed and does not carry the data. The client reads the resource again. */
model EngineEvent {
  seq: int64;
  topic: EventTopic;

  /** `null` for a change that has no session, for example `memory` for a bank. */
  session: SessionId | null;

  at: Millis;
}

model EventList {
  ...ListOf<EngineEvent>;

  /** The newest seq of this tenant. Ask with `since` set to it next time. It comes from a counter row per tenant, updated in the event's transaction. */
  seq: int64;

  /** Changes when the engine's event log restarts (for example a restore of the database). */
  epoch: Millis;

  /** `true` when the engine no longer holds the asked seq. Read everything again. */
  isReset: boolean;
}

// ═════════════════════════════ models: memory ═════════════════════════════

/** How a recall filters the tags. It is Hindsight's `tags_match`. */
union TagsMatch {
  "any",
  "all",
  "any_strict",
  "all_strict",
  "exact",
}

model RecallAsk {
  /** The question. Free text goes in the body. Redacted. */
  query: string;

  /**
   * The banks to search. Left out: the personal bank and the project bank of the current repository. A bank that the tenant
   * may not use gives `403002`. Hindsight takes one bank per call, so the engine calls each bank and merges by score.
   */
  banks?: BankId[];

  /** Tags that narrow the search, for example `repo:<remote>` or `kind:decisions`. */
  tags?: string[];

  tagsMatch?: TagsMatch;

  budget: "low" | "mid" | "high";

  /** The most tokens of text to give back. */
  maxTokens?: int32;
}

/** A memory. It comes from a fact of the ledger. It is context for an agent and never evidence. */
/** Reflect over one bank. Hindsight reflects over one bank, so there is one `bank`. */
model ReflectAsk {
  /** The question. Redacted. */
  query: string;

  /** The bank to reflect over. Left out: the personal bank. A bank that the tenant may not use gives `403002`. */
  bank?: BankId;

  tags?: string[];
  tagsMatch?: TagsMatch;
  budget: "low" | "mid" | "high";
  maxTokens?: int32;
}

model Memory {
  /** Hindsight's id of the memory unit. */
  id: string;

  bank: BankId;
  text: string;

  /** The fact that the memory came from (the document id). `null` when the fact is gone from the ledger. */
  factId: FactId | null;

  section: Section;

  /** The date of the fact (`firstAt`). */
  at: Millis;

  /** The repository, as the normalised remote. `null` when there was none. */
  repo: string | null;

  branch: string | null;
  session: SessionId | null;

  /** Always set. For example "Recalled memory: it may be stale. Check it against the code." In the caller's language. */
  staleNote: string;

  /** Hindsight's score, when it gives one. */
  score?: float64;
}

model RecallAnswer {
  ...ListOf<Memory>;

  /** The banks that the engine searched. */
  banks: BankId[];

  /** The text for an agent: the memories and the stale note together. */
  text: string;
}

model ReflectAnswer {
  /** The answer, with the stale note. */
  text: string;

  /** The memories that the answer rests on, when Hindsight names them. Research does not confirm that it does: an empty list is valid. */
  sources: Memory[];

  /** The one bank that the engine reflected over. */
  banks: BankId[];
  staleNote: string;
}

model Bank {
  id: BankId;
  kind: "personal" | "project";

  /** The repository hash that the bank serves. For `personal`, the tenant. */
  name: string;

  /** `true` when the tenant's facts go into this bank (a `project` row exists and the token's groups hold its group). */
  isWritable: boolean;
}

model Me {
  /** The tenant: the `sub` claim. */
  tenant: string;

  /** The name for people, when the token has one. */
  name: string | null;

  groups: string[];
  banks: Bank[];

  /** When the token ends. */
  expiresAt: Millis;
}

model MemoryOutboxState {
  waiting: int32;
  failed: int32;
}

model Health {
  isOk: true;

  /** The API version. Stays `1` for all of `/api/v1/`. */
  version: 1;

  /** The engine's version. */
  engine: string;

  startedAt: Millis;

  /** The route groups this engine serves: `sessions`, `chunks`, `recaps`, `facts`, `briefs`, `proposals`, `events`, `memory`, `projects`, `tenants`. */
  features: string[];

  /** How many memory outbox rows wait and how many are `failed`, over all tenants of this engine. */
  memoryOutbox: MemoryOutboxState;

  /** `up`: Hindsight answers. `down`: it does not, and recall gives `503005`. `off`: the engine runs without memory. */
  memory: "up" | "down" | "off";
}

// ═════════════════════════════ health and me ═════════════════════════════

@tag("Engine")
namespace EngineRoutes {
  /**
   * The ping. It needs no token and answers no secret.
   *
   * **Used by:** the edge's `remote` adapter before it calls, and its "engine offline" probe. The Kubernetes probes.
   */
  @summary("Health and features")
  @route("/api/v1/health/")
  @get
  @useAuth(NoAuth)
  op health(...RequestId): Health;

  /**
   * Who the token is: the tenant, the groups and the banks that the tenant may use. It reads the token and changes nothing.
   *
   * **Used by:** the edge, to fill `GET /api/v1/account/` of the local API and to pick the project bank. `tab-recap whoami`
   * through the edge.
   */
  @summary("Get the caller")
  @route("/api/v1/me/")
  @get
  op me(...RequestId): Me;
}

// ═════════════════════════════ sessions ═════════════════════════════

@tag("Sessions")
namespace SessionRoutes {
  /**
   * Follows a session: the engine starts to keep a ledger for it. It creates the session, or updates `machine`, `cwdHash`,
   * `repo` and `title` on one that exists. `agent` cannot change. A repeat with the same body changes nothing.
   *
   * **Used by:** the edge when a session first appears in a herdr pane, and again when the repository, the branch or the
   * visibility of the session changes (`EnginePort.follow`). A new session id after `/clear` is followed before `_/started/`.
   */
  @summary("Follow a session")
  @route("/api/v1/sessions/")
  @post
  op follow(...RequestId, @body body: SessionFollow): Session | Created<Session> | BadRequest;

  /**
   * One session, with the engine's cursor.
   *
   * **Used by:** the edge's push loop, to find where to resume after `409010 stale-cursor` and after an offline time
   * (`EnginePort.session`). The edge reads its local transcript again from `cursor`.
   */
  @summary("Get a session")
  @route("/api/v1/sessions/{session}/")
  @get
  op get(...RequestId, @path session: SessionId): Session | NotFound;

  /**
   * Stops following. The engine stops its runs for the session. It keeps the facts and the memories, so a later follow
   * with the same id carries on. It does not delete data. A tenant that wants its data gone asks for the deletion of the tenant.
   *
   * **Used by:** the edge when a session is gone from every pane for good (`EnginePort.unfollow`).
   */
  @summary("Unfollow a session")
  @route("/api/v1/sessions/{session}/")
  @delete
  op unfollow(...RequestId, @path session: SessionId): NoContentResponse | NotFound;
}

@tag("Chunks")
namespace ChunkRoutes {
  /**
   * Pushes a redacted chunk. See "Pushing chunks" for the cursor rules. The call is safe to repeat: the idempotency key is
   * `(session, cursorBefore)`, and an `Idempotency-Key` header is also taken. The engine answers `202` when it holds the
   * chunk, before any model job runs. The recap comes later and an event says so.
   *
   * **Used by:** the edge's push loop (`EnginePort.ingest`). It saves the chunk's `cursorAfter` when the answer is `202`, and it
   * retries on `503001`, on a network error and on `401002` (after a refresh). On `429002` it waits `Retry-After`.
   */
  @summary("Push a chunk")
  @route("/api/v1/sessions/{session}/chunks/")
  @post
  op push(
    ...RequestId,
    ...IdempotencyKey,
    @path session: SessionId,
    @body chunk: Chunk,
  ): Accepted<ChunkAccepted> | BadRequest | NotFound | Conflict | TooLarge;
}

@tag("Sessions")
namespace SessionEventRoutes {
  /**
   * A turn of the agent ended. The engine may queue a recap run, and it writes `needs` when `attention` is `blocked`.
   *
   * **Used by:** the edge's hook handler on `Stop` and on the idle and error hooks (`EnginePort.turnEnded`).
   */
  @summary("A turn ended")
  @route("/api/v1/sessions/{session}/_/turn-ended/")
  @post
  op turnEnded(
    ...RequestId,
    ...IdempotencyKey,
    @path session: SessionId,
    @body body: TurnEnded,
  ): Accepted<{ session: SessionId; isQueued: boolean }> | BadRequest | NotFound;

  /**
   * An agent session started. For `clear` and `resume`, the engine carries the open facts of `previous` to this session. The
   * edge follows the new session id first. An id with no session row answers `404008`.
   *
   * **Used by:** the edge's hook handler on `SessionStart` (`EnginePort.started`).
   */
  @summary("A session started")
  @route("/api/v1/sessions/{session}/_/started/")
  @post
  op started(
    ...RequestId,
    ...IdempotencyKey,
    @path session: SessionId,
    @body body: SessionStarted,
  ): SessionCarried | BadRequest | NotFound;

  /**
   * The agent compacted. The engine answers the text that the edge types back into the lane. The text holds the open
   * facts and, when the memory setting is on, memories of the project bank.
   *
   * **Used by:** the edge's compaction path, after PreCompact and after the compaction ends (`EnginePort.compacted`). A restore
   * after `/clear` is rendered at the edge from its cached facts and does not call this route.
   */
  @summary("A session compacted")
  @route("/api/v1/sessions/{session}/_/compacted/")
  @post
  op compacted(
    ...RequestId,
    ...IdempotencyKey,
    @path session: SessionId,
    @body body: SessionCompacted,
  ): Restore | BadRequest | NotFound;
}

// ═════════════════════════════ recap, facts, history ═════════════════════════════

@tag("Recaps")
namespace RecapRoutes {
  /**
   * The recap document of a session.
   *
   * **Used by:** the edge's read cache, on a `recap` event and at start. The column, the Desktop publisher and the hook
   * feed read the cache, not this route. `tab-recap show` and the expanded view call it and wait.
   */
  @summary("Get a recap")
  @route("/api/v1/sessions/{session}/recap/")
  @get
  op get(...RequestId, @path session: SessionId): Recap | NotFound;
}

@tag("Facts")
namespace FactRoutes {
  /**
   * The facts of a session. `state=open` is the default.
   *
   * **Used by:** the edge's read cache of open facts and of the facts closed inside the hook feed's window (`state=all` with
   * `closedSince`), on a `facts` event. `tab-recap facts`. The agent tools' `list` reads the cache.
   */
  @summary("List facts")
  @route("/api/v1/sessions/{session}/facts/")
  @get
  op list(
    ...RequestId,
    @path session: SessionId,

    /** `open`, `closed` or `all`. */
    @query state?: "open" | "closed" | "all" = "open",

    /** Only the closed facts closed at or after this time. */
    @query closedSince?: Millis,
  ): ListOf<Fact> | NotFound;

  /**
   * The closed facts of a session, newest first.
   *
   * **Used by:** the handoff text and the expanded view at the edge (`EnginePort.history`).
   */
  @summary("List history")
  @route("/api/v1/sessions/{session}/history/")
  @get
  op history(
    ...RequestId,
    @path session: SessionId,

    /** Only the facts closed at or after this time. */
    @query closedSince?: Millis,
  ): ListOf<HistoryFact> | NotFound;
}

// ═════════════════════════════ briefs ═════════════════════════════

@tag("Briefs")
namespace BriefRoutes {
  /**
   * Asks for a compaction brief. The edge sends the material that only it has (the transcript tail, the break time, the
   * note). The engine adds the ledger, and the memories of the project bank when the setting is on, and runs the model job.
   * It answers `202` with the brief in `queued`. The body limit of this route is 512 KiB (`413001`).
   *
   * **Used by:** the edge's compaction path, before it types the compaction request (`EnginePort.brief`), and the handoff
   * path.
   */
  @summary("Ask for a brief")
  @route("/api/v1/sessions/{session}/briefs/")
  @post
  op create(
    ...RequestId,
    ...IdempotencyKey,
    @path session: SessionId,
    @body ask: BriefAsk,
  ): Accepted<Brief> | BadRequest | NotFound | TooLarge;

  /**
   * One brief. With `wait` (at most 28 s) it answers when the state changes, or when the wait runs out.
   *
   * **Used by:** the edge's compaction path, until `ready` or its deadline.
   */
  @summary("Get a brief")
  @route("/api/v1/briefs/{id}/")
  @get
  op get(...RequestId, @path id: Uuid7, ...WaitQuery): Brief | NotFound;
}

// ═════════════════════════════ proposals ═════════════════════════════

@tag("Proposals")
namespace ProposalRoutes {
  /**
   * An agent proposes to close a fact or to add one. The engine stores it and answers `202` with the proposal in
   * `pending`. A review job judges it, reading the stored entries that the evidence names. The edge pushes the pending chunk
   * before it posts. The engine owns the proposal: the edge no longer drops pending ones at its start.
   *
   * **Used by:** the edge's agent-tools relay on `hooks.sock`, for `recap_propose_close` and `recap_propose_add`
   * (`EnginePort.propose`). The agent never holds a token.
   */
  @summary("Propose a change")
  @route("/api/v1/sessions/{session}/proposals/")
  @post
  op create(
    ...RequestId,
    ...IdempotencyKey,
    @path session: SessionId,
    @body ask: ProposalAsk,
  ): Accepted<Proposal> | BadRequest | NotFound | Conflict;

  /**
   * One proposal. With `wait` (at most 45 s) it answers when the verdict changes, or when the wait runs out.
   *
   * **Used by:** the edge's agent-tools relay, until the verdict is not `pending`.
   */
  @summary("Get a proposal")
  @route("/api/v1/proposals/{id}/")
  @get
  op get(...RequestId, @path id: Uuid7, ...WaitQuery): Proposal | NotFound;
}

// ═════════════════════════════ events ═════════════════════════════

@tag("Events")
namespace EventRoutes {
  /**
   * A long-poll stream of the caller's tenant. The shape is the one of the local API's events. An event says what changed
   * and does not carry the data. Keep `epoch` and `seq`. A new `epoch` or `isReset: true` means: read everything that you
   * cache again. `seq` comes from a counter row per tenant that is updated in the same transaction as the event: the row lock
   * orders the commits, so a reader never skips a lower `seq` that commits late. Any replica of the `api` role answers, and a
   * held call on one replica wakes by `LISTEN`/`NOTIFY` when another replica writes. With `wait` the call is held for at most
   * 28 s, and it ends at the token's `exp` with `401002`.
   *
   * **Used by:** the edge's cache feeder, always, while the engine is `remote`. After an event the edge reads the resource and
   * writes the cache.
   */
  @summary("Wait for events")
  @route("/api/v1/events/")
  @get
  op list(
    ...RequestId,

    /** Answer the events after this seq. */
    @query since?: int64,

    ...WaitQuery,
  ): EventList | BadRequest;
}

// ═════════════════════════════ memory ═════════════════════════════

@tag("Memory")
namespace MemoryRoutes {
  /**
   * Recalls memories. The engine checks the bank access of the token on every call. It asks Hindsight once per bank with the
   * tags, merges the results by score, and adds the stale note to each memory. It never answers a bank that the tenant may not
   * use.
   *
   * **Used by:** the edge, for the agent tool `memory_recall` (relay on `hooks.sock`) in remote mode. The engine's job runner
   * also recalls, for briefs and handoffs, with the same path inside, and wraps the text in the memory marker.
   */
  @summary("Recall memories")
  @route("/api/v1/memory/_/recall/")
  @post
  op recall(...RequestId, @body ask: RecallAsk): RecallAnswer | BadRequest | Forbidden | MemoryUnavailable;

  /**
   * Reflects: Hindsight reasons over one bank and answers text. Same checks as recall. The answer carries the stale note and,
   * when Hindsight names them, the memories it rests on.
   *
   * **Used by:** the edge, for the agent tool `memory_reflect`.
   */
  @summary("Reflect on memories")
  @route("/api/v1/memory/_/reflect/")
  @post
  op reflect(...RequestId, @body ask: ReflectAsk): ReflectAnswer | BadRequest | Forbidden | MemoryUnavailable;

  /**
   * The banks that the caller may use: the personal bank and the project banks whose `project` row names a group in the caller's
   * groups.
   *
   * **Used by:** the edge, to check a `banks` list before it sends a recall, and `tab-recap memory banks`.
   */
  @summary("List banks")
  @route("/api/v1/memory/banks/")
  @get
  op banks(...RequestId): ListOf<Bank>;
}

// ═════════════════════════════ admin ═════════════════════════════

/** A map from a repository to the group that may use its project bank. */
model ProjectAdd {
  /** The hash of the normalised remote: the first 16 hex characters of its SHA-256. */
  remoteHash: string;

  /** The Authentik group whose members may read and write `project-<remoteHash>`. */
  group: string;
}

model Project {
  id: Uuid7;
  url: ItemUrl;
  remoteHash: string;
  group: string;
  createdAt: Millis;
}

model TenantDeletion {
  tenant: string;

  /** `true` when the engine queued the deletion. A repeat answers `202` too. */
  isQueued: boolean;

  /** `true` when the tenant's documents in project banks stay. */
  isProjectKept: boolean;
}

@tag("Admin")
namespace AdminRoutes {
  /**
   * Maps a repository hash to a group. A fact goes to a project bank only when a row exists and the token's `groups` hold its
   * group, because the client names the repository. Admin group only (`403004`).
   *
   * **Used by:** an operator with the admin group. Not the edge.
   */
  @summary("Add a project")
  @route("/api/v1/projects/")
  @post
  op add(...RequestId, @body body: ProjectAdd): Created<Project> | BadRequest | Forbidden | Conflict;

  /**
   * Removes the map. The documents already in the project bank stay. Admin group only (`403004`).
   *
   * **Used by:** an operator with the admin group.
   */
  @summary("Remove a project")
  @route("/api/v1/projects/{id}/")
  @delete
  op remove(...RequestId, @path id: Uuid7): NoContentResponse | Forbidden | NotFound;

  /**
   * Deletes a tenant: its engine rows, its personal bank (`DELETE /banks/user-<sub>`) and, when `isProjectKept` is `false`,
   * the documents that `memory_document` lists for it in project banks. Memory is deleted by document id, never by tag. Chunk
   * entries go after `chunkRetentionDays`. A repeat answers `202` too. Admin group only (`403004`).
   *
   * **Used by:** an operator with the admin group.
   */
  @summary("Delete a tenant")
  @route("/api/v1/tenants/{tenant}/")
  @delete
  op deleteTenant(
    ...RequestId,
    @path tenant: string,

    /** `true` (default): the tenant's documents in project banks stay. */
    @query isProjectKept?: boolean = true,
  ): Accepted<TenantDeletion> | Forbidden;
}
