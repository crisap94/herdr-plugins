import "@typespec/http";
import "@typespec/openapi";

using Http;
using OpenAPI;

/**
 * The additions of the memory-engine change (decision D10) to the local API of the tab-recap daemon (`daemon-api`). This file
 * stands alone and compiles alone. The lead merges it into `openspec/changes/daemon-api/api/main.tsp`: the shared scalars and
 * models below already exist there under the same names, so the merge drops them and keeps the account namespace, the new
 * models, the new settings, the new features, the new event topics and the new error.
 *
 * Nothing in `daemon-api` changes. The listeners, the conventions, the errors and every route stay. Each addition only adds.
 *
 * ## What is added
 *
 * | Kind | Addition |
 * | --- | --- |
 * | Routes | `GET /api/v1/account/`, `POST /api/v1/account/_/login/`, `DELETE /api/v1/account/` |
 * | Settings | `engine`, `engineUrl`, `memory`, `redactPatterns`, and the new value `endpoint` of `backend` with `endpointUrl`, `endpointProtocol`, `endpointKeyEnv` |
 * | Features | `account`, `engine-remote`, `memory` in `GET /api/v1/health/` |
 * | Event topics | `account`, `engine` |
 * | Error | `503004 engine-unreachable` |
 *
 * ## The account
 *
 * A user signs in once per machine with Authentik. The CLI never holds a token. `tab-recap login` asks the daemon. The
 * daemon runs the OAuth2 device flow (`POST /application/o/device/`, then polls `/application/o/token/`) and answers the user
 * code and the URL. The daemon keeps the refresh token at `<state>/auth/token.json`, mode 0600, and no API route ever returns
 * a token. The engine setting must be `remote`: a machine in `local` mode has no account.
 *
 * ## The engine state
 *
 * `GET /api/v1/account/` also tells the state of the link to the engine (`connected`, `offline`, `local`), so the column and
 * the mod can say "engine offline". A change of that state, or of the sign-in state, writes an event with the topic `engine`
 * or `account`. The event does not carry the data. The client reads the account again. The edge has no chunk outbox: it
 * resumes from the engine's cursor.
 *
 * The edge keeps its read cache and its resume state keyed by the `sub` of the signed-in user. A sign-in with another `sub`
 * drops both.
 *
 * ## The new error
 *
 * `503004 engine-unreachable` is answered only where an answer cannot come from the cache: the expanded view, a handoff
 * preview and a brief. A route that the cache can serve never answers it. A sign-in that Authentik does not answer is
 * `503001`.
 */
@service(#{ title: "tab-recap daemon API: additions of the memory engine" })
@info(#{ version: "v1 (design)" })
@server("http://localhost", "API socket: <state>/api/api.sock. Unix socket, no token. Used by the CLIs and the popups.")
@useAuth(NoAuth | ApiKeyAuth<ApiKeyLocation.header, "X-Auth-Token">)
namespace TabRecapDaemonAdditions;

// ═════════════════════════════ shared (as in daemon-api) ═════════════════════════════

/** Milliseconds since the epoch. */
scalar Millis extends int64;

/** The item's own path. It answers `GET`. */
scalar ItemUrl extends string;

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

@doc("409008 unsupported (the engine setting is `local`, so there is no account).")
model Conflict {
  @statusCode status: 409;
  @body body: ApiError;
}

@doc("503001 unavailable (Authentik does not answer), 503004 engine-unreachable (an answer cannot come from the cache).")
model Unavailable {
  @statusCode status: 503;
  @body body: ApiError;
}

model RequestId {
  @header("X-Request-Id") requestId?: string;
}

/** Waits for a change, at most 28 seconds. */
model WaitQuery {
  @query wait?: int32;
}

model Accepted<T> {
  @statusCode status: 202;
  @body body: T;
}

// ═════════════════════════════ models ═════════════════════════════

/** The user that the daemon signed in. */
model AccountUser {
  /** The `sub` claim: the tenant of the engine. */
  sub: string;

  /** The name for people, when the token has one. */
  name: string | null;
}

/** The link between the daemon and the engine. */
model EngineLink {
  /** The `engine` setting. */
  mode: "local" | "remote";

  /** The `engineUrl` setting. `null` in `local` mode. */
  url: string | null;

  /**
   * `local`: the engine runs in the daemon. `connected`: the last call to the engine worked. `offline`: it did not, and the
   * daemon pushes nothing, shows the last cached recap and resumes from the engine's cursor when the engine returns.
   */
  state: "local" | "connected" | "offline";

  /** The time of the last good call. `null` before the first one. */
  connectedAt: Millis | null;
}

model Account {
  url: ItemUrl;

  /**
   * `signed-out`: no refresh token. `signing-in`: a device flow runs. `signed-in`: the token works. `expired`: the refresh
   * token no longer works, and the user signs in again. `local`: the engine setting is `local` and there is no account.
   */
  state: "signed-out" | "signing-in" | "signed-in" | "expired" | "local";

  user: AccountUser | null;

  /** The groups of the user, as the engine last saw them. */
  groups: string[];

  engine: EngineLink;

  /** Memory: `on` when the setting is on and the engine's memory answers. */
  memory: "on" | "off" | "down";

  /** A line for a CLI to print, in the operator's language. */
  text: string;
}

/** The start of a device flow. The user opens the URL and types the code. */
model AccountLogin {
  /** The code that the user types. */
  userCode: string;

  /** The page where the user types it. */
  verificationUri: string;

  /** The page with the code filled in. A mod can open it. `null` when Authentik gives none. */
  verificationUriComplete: string | null;

  /** When the code stops working. */
  expiresAt: Millis;

  /** The words to print, with the code and the URL, in the operator's language. */
  text: string;
}

// ═════════════════════════════ settings ═════════════════════════════

/**
 * The new setting ids. They are rows of `GET /api/v1/settings/` and keys of the body of `PATCH /api/v1/settings/` like any
 * other. This model only types them. Each is read from `config.env`, and a setting set in the environment is locked.
 */
model EngineSettings {
  /** `local` (default): the engine runs in the daemon on SQLite. `remote`: it runs at `engineUrl`, and it needs `sessionScopes` `on`. Applies on `restart`. */
  engine?: "local" | "remote";

  /** The engine's URL, for example `https://recap-engine.example.test`. Needed when `engine` is `remote`. Applies on `restart`. */
  engineUrl?: string;

  /**
   * `on`: accepted facts become memories (redacted first), and the agent tools `memory_recall` and `memory_reflect` work. `off`
   * (default). Data leaves the machine when this is `on`, even with `engine` `local`. The edge sends it in each settings
   * snapshot. Applies `now`.
   */
  memory?: "on" | "off";

  /** Extra redaction patterns of the operator, one regular expression per line. They add to the built-in list and mark a match `[redacted:<rule>]`. Applies `now`. */
  redactPatterns?: string;

  /**
   * The model job's backend. The new value is `endpoint`: a plain HTTP model endpoint, with no CLI. The old values stay:
   * `claude`, `codex`, `opencode`, `custom`.
   */
  backend?: "claude" | "codex" | "opencode" | "custom" | "endpoint";

  /** The endpoint's base URL, when `backend` is `endpoint`. */
  endpointUrl?: string;

  /** `openai` (OpenAI-compatible chat or responses) or `anthropic` (Messages). */
  endpointProtocol?: "openai" | "anthropic";

  /** The NAME of the environment variable that holds the key. The setting never holds the key. */
  endpointKeyEnv?: string;
}

// ═════════════════════════════ features and events ═════════════════════════════

/** The route groups that `features` of `GET /api/v1/health/` can now list, next to the existing ones. */
union NewFeature {
  "account",
  "engine-remote",
  "memory",
}

/** The topics that `EventTopic` gains, next to the existing ones. */
union NewEventTopic {
  /** The sign-in state or the user changed. Read `GET /api/v1/account/`. */
  "account",

  /** The link to the engine changed (`connected`, `offline`). Read `GET /api/v1/account/`. */
  "engine",
}

// ═════════════════════════════ account ═════════════════════════════

@tag("Account")
namespace AccountRoutes {
  /**
   * The account and the link to the engine. It never answers a token. With `wait` (at most 28 s) it answers when the
   * state changes, or when the wait runs out, so `tab-recap login` follows a device flow to its end with one held call.
   *
   * **New.** `wait` is the one place where a singleton is held. It stands in for a login item, since the flow has one
   * user at a time on a machine.
   *
   * **Used by:** `tab-recap whoami`, `tab-recap login` (while it waits), the mod's account button, the column's "engine
   * offline" line.
   */
  @summary("Get the account")
  @route("/api/v1/account/")
  @get
  op get(...RequestId, ...WaitQuery): Account | Unavailable;

  /**
   * Starts the device flow of Authentik and answers the code and the URL. The daemon polls the token endpoint by itself
   * until the user signs in or the code runs out, and it keeps the refresh token at `<state>/auth/token.json` (mode 0600).
   * A second call while a flow runs answers the same code. In `local` mode it answers `409008 unsupported`.
   *
   * **New.**
   *
   * **Used by:** `tab-recap login`, the mod's sign-in button.
   */
  @summary("Start a sign-in")
  @route("/api/v1/account/_/login/")
  @post
  op login(...RequestId): Accepted<AccountLogin> | Conflict | Unavailable;

  /**
   * Signs out: the daemon forgets the refresh token and deletes `<state>/auth/token.json`. It does not delete data in the
   * engine. The edge keeps its read cache and its resume state, keyed by `sub`: the same user who signs in again keeps them, and
   * a sign-in with another `sub` drops both, so nothing of one user goes to the engine with the token of another. A call when
   * nobody is signed in answers `204` too.
   *
   * **New.**
   *
   * **Used by:** `tab-recap logout`, the mod's sign-out button.
   */
  @summary("Sign out")
  @route("/api/v1/account/")
  @delete
  op logout(...RequestId): NoContentResponse;
}
