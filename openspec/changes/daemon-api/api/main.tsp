import "@typespec/http";
import "@typespec/openapi";

using Http;
using OpenAPI;

/**
 * The one API of the tab-recap daemon. The daemon is the only process that runs tab-recap's logic and the only writer of its
 * store. The CLIs, the setup and compaction popups and the herdr-app mod are thin clients of this API.
 *
 * This API has only the endpoints that a client needs today. Each endpoint names its client in **Used by**. The section
 * "How the API grows" says how a new endpoint gets in.
 *
 * ## Listeners
 *
 * | Listener | Clients | Auth |
 * | --- | --- | --- |
 * | `<state>/api/api.sock` (unix socket, mode 0600) | CLIs, popups | None. The file mode is the guard. |
 * | `127.0.0.1:<port>` (TCP, port in `api.json`) | herdr-app mod | `X-Auth-Token: <token from api.json>`. `GET /api/v1/health/` needs no token. |
 *
 * Both listeners serve one router. The daemon serves them from its start, whatever recap host is on.
 * The view panes keep `view.sock` and the agent hooks keep `hooks.sock`. They are not part of this API.
 *
 * ## Conventions
 *
 * The conventions follow the Ubidots REST API v2.0.
 *
 * | Kind | Pattern | Example |
 * | --- | --- | --- |
 * | Collection | `/api/v1/{collection}/` | `POST /api/v1/compactions/` |
 * | Item | `/api/v1/{collection}/{id}/` | `GET /api/v1/compactions/{id}/` |
 * | Sub-resource | `/api/v1/{collection}/{id}/{sub}/` | `DELETE /api/v1/tabs/{tab}/lease/` |
 * | Action | `/api/v1/{collection}/{id}/_/{verb}/` or `/api/v1/{collection}/_/{verb}/` | `POST /api/v1/tabs/{tab}/_/refresh/` |
 * | Singleton | `/api/v1/{name}/` | `GET /api/v1/settings/` |
 *
 * - Collections are plural nouns in kebab-case. An action is a verb in kebab-case after `_/`. Every path ends with `/`. The
 *   daemon also takes a path without it.
 * - `GET` reads and changes nothing. `POST` on a collection starts an item (`202` with it). `PATCH` changes the given fields
 *   (`200`). `DELETE` ends a thing that a client made (`204`). `POST` on `_/{verb}/` does something that is not a field
 *   change. `PUT` is not used.
 * - Every item that the API gives out with a `url` answers `GET` at that `url`.
 * - A list is always an object: `{"results": [...]}`. Never a bare array.
 * - Field names are camelCase. A boolean starts with `is`. A time is milliseconds since the epoch, in a field that ends with
 *   `At`. Free text goes in the body, never in the query string.
 * - A response that a CLI prints has a `text` field in the operator's language.
 * - No path, field name or error code names a harness or an agent kind. A kind is only a value.
 *
 * ## Errors
 *
 * Every error answers `{"code", "error", "message", "detail"}`. `code` is the HTTP status times 1000 plus a case number, for
 * example `404003`. `error` is the same case as a stable word, for example `unknown-pane`. `message` is for people. For
 * `400001 validation`, `detail` maps each bad field to a list of messages. A client branches on `code` or `error`, never on
 * `message`.
 *
 * The codes that no operation lists, because any request can get them:
 *
 * | Code | Error | When |
 * | --- | --- | --- |
 * | `401001` | `unauthorized` | TCP without a good `X-Auth-Token`. |
 * | `403001` | `bad-host` | TCP with a `Host` that is not the loopback address and port. |
 * | `404001` | `not-found` | No route has this path. |
 * | `405001` | `method-not-allowed` | The route has no handler for this method. |
 * | `413001` | `payload-too-large` | The body is over 64 KiB. |
 * | `415001` | `unsupported-media-type` | The body is not JSON. |
 * | `500001` | `internal` | Anything that is not a refusal. The daemon logs it with the request id. |
 *
 * ## Headers
 *
 * | Header | Direction | Meaning |
 * | --- | --- | --- |
 * | `X-Auth-Token` | request | The token, on TCP only. |
 * | `X-Request-Id` | both | The daemon makes one when the client sends none, and always sends it back. |
 * | `Idempotency-Key` | request | On a `POST` that starts work or types into a lane. A repeat within 10 minutes gets the first answer and starts nothing. |
 * | `Cache-Control: no-store` | response | On every answer. |
 *
 * ## Middleware chain
 *
 * 1. **Request id.** Read or make `X-Request-Id`.
 * 2. **Access log.** The method, the path, the status, the time and the request id. Never a body or a token.
 * 3. **Listener guard.** On TCP: `Host` (`403001`), then `X-Auth-Token` (`401001`), except on `GET /api/v1/health/`.
 * 4. **Path.** Add a missing trailing `/`. Send an old `/v1/...` path to its new handler with the old shape.
 * 5. **Body.** JSON only (`415001`), at most 64 KiB (`413001`), and it must parse (`400002`).
 * 6. **Idempotency.** For a `POST` with a key, answer a repeat from memory.
 * 7. **Handler.** Check the body (`400001` with `detail`), then call one daemon command.
 * 8. **Error mapper.** Each refusal gets the error shape. Anything else gets `500001` and is logged with the request id.
 *
 * ## Held requests
 *
 * A request with `?wait=` (events, a handoff) is held for at most 28 s. Each listener sets its idle timeout above that, so the
 * listener never closes a held request first. Bun closes a request that sends nothing after 10 s unless it is told otherwise.
 * When that happens, the client reads "not running" while the work goes on, and it asks again.
 *
 * ## How the API grows
 *
 * Inside `/api/v1/` a change only adds: an endpoint, an optional field, an optional query parameter, an event topic or an
 * error code. `GET /api/v1/health/` lists the route groups in `features`, so a client checks for a group, not a version.
 *
 * - **A new endpoint** needs a named client and a daemon command behind it. Its noun comes from `CONTEXT.md`.
 * - **A field change** is `PATCH` on the item. A new `_/{verb}/` action is only for work that is not a field change.
 * - **A list that can pass 200 items** gets `page` and `page_size`, and adds `count`, `next` and `previous` next to
 *   `results`. A list without `page` keeps answering everything.
 * - **A filter** is a query parameter `{field}` or `{field}__{lookup}`. The lookups are `in` (comma list), `gte`, `lte`,
 *   `contains` and `isnull`. Each list adds a filter only when a client needs it.
 * - **A new event topic** is added when a client must react to a change without asking again.
 * - **Waiting** with `?wait=<s>` is for an accepted item that a client follows to its end.
 * - **A breaking change** gets `/api/v2/`, served next to `/api/v1/` for at least one release.
 * - **The next resource in line** is the agent's proposals: `GET /api/v1/tabs/{tab}/proposals/` and a `proposal` topic, when
 *   the desktop shows them. Until then the agent reaches its proposals only through `POST /agent/mcp` on `hooks.sock`. That
 *   route is a harness edge, like the hook routes, and is not part of this API.
 *
 * ## Old paths
 *
 * The 12 routes of today's Desktop API stay on their `/v1/...` paths with their old shapes and `Authorization: Bearer` until
 * the mod and the CLIs use the new paths (MR 8 removes them). The twelfth is `GET` and `PUT /v1/settings`, on `main` since
 * 3.15.0. Each operation names the old path it replaces.
 *
 * Each operation says **Today** (served now, unchanged), **Changed** (served now, moves or grows, with its merge request) or
 * **New** (with its merge request).
 */
@service(#{ title: "tab-recap daemon API" })
@info(#{ version: "v1 (design)" })
@server("http://localhost", "API socket: <state>/api/api.sock. Unix socket, no token. Used by the CLIs and the popups.")
@server(
  "http://127.0.0.1:{port}",
  "Loopback TCP. The port and the token are in api.json. Used by the herdr-app mod.",
  { port: string = "0" }
)
@useAuth(NoAuth | ApiKeyAuth<ApiKeyLocation.header, "X-Auth-Token">)
namespace TabRecapDaemon;

// ═════════════════════════════ shared ═════════════════════════════

scalar TabId extends string;
scalar PaneId extends string;
scalar Uuid7 extends string;

/** Milliseconds since the epoch. */
scalar Millis extends int64;

/** The item's own path, for example `/api/v1/compactions/0193…/`. It answers `GET`. */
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

@doc("400001 validation (with `detail`), 400002 bad-request, 400003 note-too-long, 400004 reply-too-long, 400005 empty-reply.")
model BadRequest {
  @statusCode status: 400;
  @body body: ApiError;
}
@doc("404001 not-found (no route has this path), 404002 unknown-tab, 404003 unknown-pane, 404004 unknown-need, 404005 unknown-compaction, 404006 unknown-handoff, 404007 unknown-host.")
model NotFound {
  @statusCode status: 404;
  @body body: ApiError;
}
@doc("409001 not-a-need, 409002 not-open, 409003 not-a-lane, 409004 typing-busy, 409005 blocked, 409006 handoff-refused, 409007 setup-busy, 409008 unsupported, 409009 idempotency-key-reused.")
model Conflict {
  @statusCode status: 409;
  @body body: ApiError;
}
@doc("429001 too-many-leases.")
model TooMany {
  @statusCode status: 429;
  @body body: ApiError;
}
@doc("503001 unavailable, 503002 daemon-stopping, 503003 source-unavailable (a handoff preview cannot read its source lane).")
model Unavailable {
  @statusCode status: 503;
  @body body: ApiError;
}

model RequestId {
  @header("X-Request-Id") requestId?: string;
}

model IdempotencyKey {
  @header("Idempotency-Key") idempotencyKey?: string;
}

/** Every list. More fields come only next to `results` (see "How the API grows"). */
model ListOf<T> {
  results: T[];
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

model Health {
  isOk: true;

  /** The API version. Stays `1` for all of `/api/v1/`. */
  version: 1;

  /** The plugin version that the daemon started with. */
  plugin: string;

  pid: int32;
  startedAt: Millis;

  /** The newest event seq. */
  seq: int64;

  /** The route groups this daemon serves: `tabs`, `needs`, `hosts`, `daemon`, `settings`, `compactions`, `handoffs`, `events`. */
  features: string[];
}

model Daemon {
  pid: int32;
  plugin: string;
  startedAt: Millis;

  /** The time of the last beat. The daemon beats once a second. */
  beatAt: Millis;

  state: "serving" | "stopping";
  slots: {
    hooks: "on" | "off";
    view: "on" | "off";
    roll: "on" | "off";
    timing: "on" | "off";

    /** The agent tools (`TAB_RECAP_AGENT_TOOLS`). */
    agent: "on" | "off";
  };
}

/** A recap host: the terminal or the desktop. */
model Host {
  id: "terminal" | "desktop";
  url: ItemUrl;

  /** The operator's switch for this host. */
  isOn: boolean;

  state: "connected" | "blind" | "off" | "blocked";

  /** The herdr socket the daemon follows for this host. */
  socket: string | null;

  /** What the daemon does after this host's change. `stopping` when both hosts are off. */
  daemon: "serving" | "stopping";

  text: string;
}

model HostChange {
  isOn?: boolean;

  /** The herdr socket that the caller sees. `ensure` sends it. */
  socket?: string;
}

/** One row of the tab index. The full document is at the item path. */
model TabRow {
  id: TabId;
  url: ItemUrl;
  host: "terminal" | "desktop";
  isColumnHidden: boolean;
  updatedAt: Millis;

  /** The other fields of the index row, unchanged. */
  ...Record<unknown>;
}

model Lease {
  tab: TabId;
  expiresAt: Millis;
}

model ColumnState {
  /** `null` after a collection action. */
  tab: TabId | null;

  isColumnHidden: boolean;
  text: string;
}

model Opened {
  tab: TabId | null;
  isOpened: true;
}

model NeedState {
  id: string;
  tab: TabId;
  isOpen: boolean;
}

union CompactionStage {
  "queued",
  "joined",
  "briefing",
  "compacting",
  "restoring",
  "compacted",
  "failed",
  "unconfirmed",
  "skipped",
  "interrupted",
}

model Compaction {
  id: Uuid7;
  url: ItemUrl;
  tab: TabId;
  pane: PaneId;
  origin: "operator" | "auto" | "request";
  stage: CompactionStage;

  /** The reason of a `failed` or `skipped` stage. */
  reason: string | null;

  createdAt: Millis;
  updatedAt: Millis;
  text: string;
}

model CompactionAsk {
  tab: TabId;

  /** One lane. Without it, the target setting picks the lanes: the focused lane, every lane, or the lanes of some kinds. */
  pane?: PaneId;

  /** At most 280 characters. */
  note?: string;
}

model CompactionStart {
  /** One compaction per lane that the ask reaches. Empty when the daemon asks for a note first. */
  ...ListOf<Compaction>;

  /** `true` when the setting asks for a note and none came. The daemon opened the compaction popup. */
  isAskingNote: boolean;

  text: string;
}

model CompactionPreview {
  tab: TabId;
  pane: PaneId;

  /** The registered kind of the lane. Only a value. */
  laneKind: string;

  /** The guidance text. No model call made it. */
  text: string;

  limit: 3000;
  noteLimit: 280;
}

model ClosedSource {
  pane: PaneId;
  closedAt: Millis;
}

model ClosedLane {
  pane: PaneId;
  tab: TabId;
  closedAt: Millis;
}

model Handoff {
  id: Uuid7;
  url: ItemUrl;
  tab: TabId;
  from: PaneId;
  to: PaneId;
  state: "queued" | "taken" | "answered" | "interrupted";

  /** Set when `state` is `answered`. */
  outcome: string | null;

  reason: string | null;
  createdAt: Millis;
  updatedAt: Millis;
  text: string | null;
}

model HandoffAsk {
  tab: TabId;
  from: PaneId;
  to: PaneId;
  note?: string;
  isRefreshFirst?: boolean = false;
  closed?: ClosedSource;
}

model HandoffPreviewAsk {
  tab: TabId;
  from: PaneId;
  to?: PaneId;
  note?: string;
  closed?: ClosedSource;
}

model HandoffPreview {
  tab: TabId;
  from: PaneId;
  to: PaneId | null;
  text: string;
  info: string | null;
}

model Setting {
  /** For example `locale`, `harness`, `model.codex`. */
  id: string;

  /** The `config.env` name, for example `TAB_RECAP_LOCALE`. */
  env: string;

  /** `multi` holds a comma list of `options`. */
  kind: "choice" | "multi" | "text" | "number";

  value: string;
  options: string[];

  /** Words to show for some options, in the operator's language. Left out when no option has one. */
  labels?: Record<string>;

  /** `true` when a `choice` also takes a value that is not in `options`, for example a model name. */
  isOtherAllowed?: boolean;

  /** A setting set in the environment cannot change here. */
  isLocked: boolean;

  /**
   * When a change takes effect. `restart`: the daemon reads it only at its start, for example `TAB_RECAP_AGENT_TOOLS`.
   */
  appliesOn: "now" | "restart";
}

/**
 * Every setting that the daemon reads, not only the ones that the setup modal shows. Today's list holds only the setup
 * modal's keys, so a save refuses `TAB_RECAP_AGENT_TOOLS`, `TAB_RECAP_REVIEW_*` and `TAB_RECAP_HOOKS_FEED` as `unknown`.
 */
model Settings {
  ...ListOf<Setting>;

  /** The language in use. */
  effectiveLocale: string;
}

model SettingsSaved {
  ...Settings;
  /** The ids of the settings that changed. Today's route answers `config.env` names here. */
  saved: string[];

  rejected: {
    id: string;

    /** `invalid`: the value is not one of `options`, and the setting takes no other value. */
    why: "unknown" | "locked" | "invalid";
  }[];

  /** `true` when a changed language makes the daemon recap the open tabs again. */
  isRewriting: boolean;

  /** `true` when a saved setting has `appliesOn: "restart"`. `POST /api/v1/daemon/_/restart/` applies it. */
  isRestartNeeded: boolean;
}

union EventTopic {
  "index",
  "tab",
  "notice",
  "settings",
  "hosts",
  "daemon",
}

model DaemonEvent {
  seq: int64;
  topic: EventTopic;
  tab: TabId | null;
  at: Millis;
}

model EventList {
  ...ListOf<DaemonEvent>;

  /** The newest seq. Ask with `since` set to it next time. */
  seq: int64;

  /** The `startedAt` of the daemon. A new value means a new daemon. */
  epoch: Millis;

  /** `true` when the daemon no longer holds the asked seq. Reload everything. */
  isReset: boolean;
}

// ═════════════════════════════ daemon ═════════════════════════════

@tag("Daemon")
namespace DaemonRoutes {
  /**
   * The ping. It needs no token and answers no secret.
   *
   * **Changed (MR 3).** Old path: `GET /v1/health` (it answers `ok`, not `isOk`, and no `plugin` or `features`).
   *
   * **Used by:** the mod before it calls. Each CLI, to find an older daemon. `ensure`, to wait until a new daemon answers.
   */
  @summary("Health and features")
  @route("/api/v1/health/")
  @get
  @useAuth(NoAuth)
  op health(...RequestId): Health;

  /**
   * The daemon's status.
   *
   * **New (MR 5).**
   *
   * **Used by:** `tab-recap status`, `tab-recap-desktop status`. They stop reading lock files.
   */
  @summary("Get the daemon")
  @route("/api/v1/daemon/")
  @get
  op get(...RequestId): Daemon;

  /**
   * Restarts the daemon. It answers first. Then a successor takes its place, as in the self-roll. The successor starts a
   * daemon when either host is on.
   *
   * **New (MR 5)**, together with the successor fix.
   *
   * **Used by:** the mod's restart button. It replaces `exec stop`, `start`, `ensure`.
   */
  @summary("Restart the daemon")
  @route("/api/v1/daemon/_/restart/")
  @post
  op restart(...RequestId): Accepted<Daemon> | Unavailable;
}

// ═════════════════════════════ hosts ═════════════════════════════

@tag("Hosts")
namespace HostRoutes {
  /**
   * The two recap hosts.
   *
   * **New (MR 5).**
   *
   * **Used by:** `tab-recap status` and `toggle`, `tab-recap-desktop status`, `ensure`.
   */
  @summary("List hosts")
  @route("/api/v1/hosts/")
  @get
  op list(...RequestId): ListOf<Host>;

  /**
   * One recap host.
   *
   * **New (MR 5).** It exists because each host has a `url`.
   */
  @summary("Get a host")
  @route("/api/v1/hosts/{host}/")
  @get
  op get(...RequestId, @path host: "terminal" | "desktop"): Host | NotFound;

  /**
   * Switches a host on or off, or sets the herdr socket that the caller sees. With `isOn: false` the daemon closes that
   * host's columns. It exits only when both hosts are off, and it writes `daemon.stopping` first.
   *
   * **New (MR 5).**
   *
   * **Used by:** `tab-recap start|stop|toggle` (host `terminal`), `tab-recap-desktop start|stop` (host `desktop`),
   * `ensure` (the socket). With no daemon, these commands write the switch file locally.
   */
  @summary("Change a host")
  @route("/api/v1/hosts/{host}/")
  @patch
  op update(...RequestId, @path host: "terminal" | "desktop", @body change: HostChange): Host | BadRequest | NotFound;
}

// ═════════════════════════════ tabs ═════════════════════════════

@tag("Tabs")
namespace TabRoutes {
  /**
   * The tab index.
   *
   * **Changed (MR 3).** Old path: `GET /v1/index` (it answers `{version, tabs}`).
   *
   * **Used by:** the mod (on load, on its 15 s tick, on `index` events).
   */
  @summary("List tabs")
  @route("/api/v1/tabs/")
  @get
  op list(...RequestId): ListOf<TabRow>;

  /**
   * The tab's document (the GUI tab document, version 2, `schema/gui-tab.v2.schema.json`). It merges the lanes that run on
   * other machines, and a lane from another machine has `machine` (the machine's name). A local lane has no
   * `machine` field.
   *
   * **Changed (MR 3).** Old path: `GET /v1/tabs/{tab}`.
   *
   * **Used by:** the mod. `tab-recap-desktop doc <tab>`.
   */
  @summary("Get a tab")
  @route("/api/v1/tabs/{tab}/")
  @get
  op get(...RequestId, @path tab: TabId): Record<unknown> | NotFound;

  /**
   * Recaps the tab now. A second refresh of the same tab joins the first. The recap goes to the host that owns the tab.
   *
   * **Changed (MR 3).** Old path: `POST /v1/tabs/{tab}/refresh`. After MR 2 it calls the `refresh` command directly.
   *
   * **Used by:** `tab-recap refresh`, `tab-recap-desktop refresh`, the mod's refresh buttons.
   */
  @summary("Refresh a tab")
  @route("/api/v1/tabs/{tab}/_/refresh/")
  @post
  op refresh(...RequestId, @path tab: TabId): Accepted<{ tab: TabId; isQueued: true }> | NotFound;

  /**
   * Opens the tab's expanded view as a herdr popup.
   *
   * **New (MR 5).**
   *
   * **Used by:** `tab-recap show`.
   */
  @summary("Open the expanded view")
  @route("/api/v1/tabs/{tab}/_/open-view/")
  @post
  op openView(...RequestId, @path tab: TabId): Accepted<Opened> | NotFound;
}

@tag("Tabs")
namespace LeaseRoutes {
  /**
   * Holds or renews the 60 s open lease: someone looks at this tab. The daemon holds at most 256 leases.
   *
   * **Changed (MR 3).** Old path: `PUT /v1/tabs/{tab}/open` (it answers `204`).
   *
   * **Used by:** the mod, every 20 s while the tab is open.
   */
  @summary("Hold the open lease")
  @route("/api/v1/tabs/{tab}/lease/")
  @post
  op hold(...RequestId, @path tab: TabId): Lease | TooMany;

  /**
   * Ends the open lease.
   *
   * **Changed (MR 3).** Old path: `DELETE /v1/tabs/{tab}/open`.
   *
   * **Used by:** the mod, when it leaves the tab or closes the window.
   */
  @summary("End the open lease")
  @route("/api/v1/tabs/{tab}/lease/")
  @delete
  op end(...RequestId, @path tab: TabId): NoContentResponse;
}

@tag("Columns")
namespace ColumnRoutes {
  /**
   * Flips this tab's column. Recaps continue while it is hidden. A tab's `isColumnHidden` says the result.
   *
   * **New (MR 5).** It replaces a `visibility` request row.
   *
   * **Used by:** `tab-recap column`.
   */
  @summary("Toggle a tab's column")
  @route("/api/v1/tabs/{tab}/_/toggle-column/")
  @post
  op toggle(...RequestId, @path tab: TabId): ColumnState | NotFound;

  /**
   * Flips every column.
   *
   * **New (MR 5).** It replaces a `visibility` request row with target `all`.
   *
   * **Used by:** `tab-recap columns`.
   */
  @summary("Toggle every column")
  @route("/api/v1/tabs/_/toggle-column/")
  @post
  op toggleAll(...RequestId): ColumnState;
}

// ═════════════════════════════ needs ═════════════════════════════

@tag("Needs")
namespace NeedRoutes {
  /**
   * Closes a need that the operator settled outside the recap. There is no undo. A need is a fact of the tab document,
   * so it has no `url` of its own.
   *
   * **Changed (MR 3).** Old path: `POST /v1/tabs/{tab}/needs/{id}/answer`.
   *
   * **Used by:** the mod's "Mark done" button.
   */
  @summary("Answer a need by hand")
  @route("/api/v1/tabs/{tab}/needs/{id}/_/answer/")
  @post
  op answer(...RequestId, @path tab: TabId, @path id: string): NeedState | NotFound | Conflict;

  /**
   * Pastes the operator's text into the pane, then closes the need. This types into a lane, so a retry with the same
   * `Idempotency-Key` types nothing. In v1 it serves tabs that the desktop host owns. Others get `409008 unsupported`.
   *
   * **Changed (MR 3, MR 5).** Old path: `POST /v1/tabs/{tab}/needs/{id}/reply?pane=&text=`. MR 5 takes the text in the
   * body and names this path in the red-line rules of `tab-recap/CLAUDE.md`.
   *
   * **Used by:** the mod's "Send" button on a need.
   */
  @summary("Reply to a need")
  @route("/api/v1/tabs/{tab}/needs/{id}/_/reply/")
  @post
  op reply(
    ...RequestId,
    ...IdempotencyKey,
    @path tab: TabId,
    @path id: string,
    @body request: { pane: PaneId; text: string },
  ): Accepted<NeedState> | BadRequest | NotFound | Conflict;
}

// ═════════════════════════════ compactions ═════════════════════════════

@tag("Compactions")
namespace CompactionRoutes {
  /**
   * Starts compactions. One compaction runs per lane: a lane that already compacts answers stage `joined`. With no note,
   * when the setting asks for one, the daemon opens the compaction popup and answers `isAskingNote: true`. A kind that is
   * not compactable gets `409008 unsupported`.
   *
   * **Changed (MR 5).** Old path: `POST /v1/tabs/{tab}/compact?pane=&note=` (it answers `{queued: true}`).
   *
   * **Used by:** `tab-recap compact [--note]`, the compaction popup, the mod's "Go" button.
   */
  @summary("Start compactions")
  @route("/api/v1/compactions/")
  @post
  op create(...RequestId, ...IdempotencyKey, @body ask: CompactionAsk): Accepted<CompactionStart> | BadRequest | NotFound | Conflict;

  /**
   * The guidance that a compaction of this lane would send. It makes no model call and writes nothing.
   *
   * **Changed (MR 3).** Old path: `GET /v1/tabs/{tab}/compact-message?pane=&note=`.
   *
   * **Used by:** the mod's compaction popover.
   */
  @summary("Preview a compaction")
  @route("/api/v1/compactions/_/preview/")
  @post
  op preview(...RequestId, @body ask: CompactionAsk): CompactionPreview | BadRequest | NotFound | Conflict;

  /**
   * One compaction. After a restart, an unfinished compaction answers `interrupted`.
   *
   * **New (MR 5).** It exists because each compaction has a `url`. `?wait=` comes when a client follows a compaction to
   * its end.
   */
  @summary("Get a compaction")
  @route("/api/v1/compactions/{id}/")
  @get
  op get(...RequestId, @path id: Uuid7): Compaction | NotFound;
}

// ═════════════════════════════ handoffs ═════════════════════════════

@tag("Handoffs")
namespace HandoffRoutes {
  /**
   * Starts a handoff from one lane to another.
   *
   * **New (MR 5).** It replaces the `handoff` request row.
   *
   * **Used by:** `tab-recap handoff --from --to [--note] [--refresh] [--from-closed --closed-at]`.
   */
  @summary("Start a handoff")
  @route("/api/v1/handoffs/")
  @post
  op create(...RequestId, ...IdempotencyKey, @body ask: HandoffAsk): Accepted<Handoff> | BadRequest | NotFound | Conflict;

  /**
   * One handoff. With `wait`, it answers when the state changes, or when the wait runs out.
   *
   * **New (MR 5).** It replaces the CLI's 500 ms poll of the `handoff_answer` table.
   *
   * **Used by:** `tab-recap handoff`, until `answered` or its deadline.
   */
  @summary("Get a handoff")
  @route("/api/v1/handoffs/{id}/")
  @get
  op get(...RequestId, @path id: Uuid7, ...WaitQuery): Handoff | NotFound;

  /**
   * The text that a handoff would deliver. It reads the store and types into nothing.
   *
   * **Changed (MR 3).** Old path: `GET /v1/tabs/{tab}/handoff-message?from=&to=`. MR 5 adds `note` and `closed`.
   *
   * **Used by:** `tab-recap handoff --print`, the mod's "Copy handoff" button.
   */
  @summary("Preview a handoff")
  @route("/api/v1/handoffs/_/preview/")
  @post
  op preview(...RequestId, @body ask: HandoffPreviewAsk): HandoffPreview | BadRequest | NotFound | Conflict;

  /**
   * The closed lanes of a tab that a handoff can start from.
   *
   * **New (MR 5).**
   *
   * **Used by:** `tab-recap handoff --list-closed`.
   */
  @summary("List a tab's closed lanes")
  @route("/api/v1/tabs/{tab}/closed-lanes/")
  @get
  op closedLanes(...RequestId, @path tab: TabId): ListOf<ClosedLane> | NotFound;
}

// ═════════════════════════════ settings ═════════════════════════════

@tag("Settings")
namespace SettingRoutes {
  /**
   * Every setting, and the language in use.
   *
   * **Changed (MR 4).** Today: `GET /v1/settings` (on `main` since 3.15.0) answers
   * `{locale: {setting, effective}, settings: [...]}`. The new route answers `results` and `effectiveLocale`, lists every
   * setting, and adds `appliesOn` to each one.
   *
   * **Used by:** the mod, the setup popup, `tab-recap-desktop settings`, `tab-recap status`. With no daemon, the CLI reads
   * the settings locally.
   */
  @summary("Get the settings")
  @route("/api/v1/settings/")
  @get
  op get(...RequestId): Settings | Unavailable;

  /**
   * Changes the settings that the body names, in one write: `{"locale": "es", "harness": "codex"}`. A setting that is
   * unknown or locked comes back in `rejected`. That is not an HTTP error.
   *
   * **Changed (MR 4).** Today: `PUT /v1/settings` with `{"set": {...}}`. It opens a second store connection to queue the
   * rewrites. The new route takes the changed ids as the body, is a daemon command with no second store connection, and
   * adds `isRestartNeeded`.
   *
   * **Used by:** the mod, the setup popup, `tab-recap-desktop settings set k=v…`, `tab-recap backend <id> [model]`.
   */
  @summary("Change settings")
  @route("/api/v1/settings/")
  @patch
  op update(...RequestId, @body values: Record<string>): SettingsSaved | BadRequest | Unavailable;

  /**
   * Opens the setup modal, over the given tab or over the focused one.
   *
   * **New (MR 4).**
   *
   * **Used by:** `tab-recap configure`.
   */
  @summary("Open the setup modal")
  @route("/api/v1/settings/_/open-editor/")
  @post
  op openEditor(...RequestId, @body request: { tab?: TabId }): Accepted<Opened> | Conflict;
}

// ═════════════════════════════ events ═════════════════════════════

@tag("Events")
namespace EventRoutes {
  /**
   * A long-poll stream. An event says what changed. It does not carry the data, so the client reads the resource again.
   * Keep `epoch` and `seq`. A new `epoch` (a new daemon) or `isReset: true` means: reload everything you show.
   *
   * **Changed (MR 3, MR 5).** Old path: `GET /v1/events?since=&wait=` (it answers `{seq, epoch, reset, events}`). MR 5
   * adds the topics `settings`, `hosts` and `daemon`.
   *
   * **Used by:** the mod's feed.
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

// ═════════════════════════════ agent ═════════════════════════════

@tag("Agent")
namespace AgentRoutes {
  /**
   * Handles a decoded MCP relay call (`list`, `call` or `rpc`) over `api.sock` when `TAB_RECAP_AGENT_TOOLS=on`.
   * Loopback TCP answers `404`. Body cap is 1 MiB and socket timeout exceeds the review wait.
   *
   * **Used by:** the `tab-recap` MCP relay (`agent-mcp-<harness>.mjs`).
   */
  @summary("Handle an agent MCP relay call")
  @route("/api/v1/agent/mcp/")
  @post
  op mcp(...RequestId, @body request: Record<unknown>): Record<unknown>;
}
