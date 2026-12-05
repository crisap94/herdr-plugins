import "@typespec/http";
import "@typespec/openapi";

using Http;
using OpenAPI;

/**
 * The one API of the tab-recap daemon. The CLIs, the plugin's actions and event, the setup and compaction popups and the
 * herdr-app mod are thin clients of this API. The daemon is the only process that runs tab-recap's logic. It is also the
 * only writer of the store.
 *
 * The conventions follow the Ubidots REST API v2.0.
 *
 * ## Listeners
 *
 * | Listener | Clients | Auth |
 * | --- | --- | --- |
 * | `<state>/api/api.sock` (unix socket, mode 0600) | CLI, popups | None. The file mode is the guard. |
 * | `127.0.0.1:<port>` (TCP, port in `api.json`) | herdr-app mod | `X-Auth-Token: <token from api.json>`. `GET /api/v1/health/` needs no token. |
 *
 * The view panes keep `view.sock` and the agent hooks keep `hooks.sock`. They are not part of this API.
 *
 * ## Paths
 *
 * | Kind | Pattern | Example |
 * | --- | --- | --- |
 * | Collection | `/api/v1/{collection}/` | `GET /api/v1/compactions/` |
 * | Item | `/api/v1/{collection}/{id}/` | `GET /api/v1/compactions/{id}/` |
 * | Sub-collection | `/api/v1/{collection}/{id}/{sub}/` | `GET /api/v1/tabs/{tab}/needs/` |
 * | Item action | `/api/v1/{collection}/{id}/_/{action}/` | `POST /api/v1/tabs/{tab}/_/refresh/` |
 * | Collection action | `/api/v1/{collection}/_/{action}/` | `POST /api/v1/tabs/_/toggle-column/` |
 * | Singleton | `/api/v1/{name}/` | `GET /api/v1/daemon/` |
 *
 * - Collections are plural nouns in kebab-case. Actions are verbs in kebab-case after `_/`.
 * - Every path ends with `/`. The daemon also takes the path without it.
 * - The `{id}` is the resource's own id: a herdr tab id, a herdr pane id, a UUIDv7, a host name or a setting id.
 *
 * ## Methods
 *
 * | Method | Use | Success |
 * | --- | --- | --- |
 * | `GET` | Read an item or a list. Never changes state. | `200` |
 * | `POST` on a collection | Create an item. | `201` with the item, or `202` with the item when the work continues |
 * | `PATCH` on an item | Change the given fields only. | `200` with the item |
 * | `POST` on `_/{action}/` | Do something that is not a field change. | `200` with the result, or `202` with the item that tracks the work |
 * | `DELETE` | Not used. No resource is deleted through this API. | — |
 *
 * `PUT` is not used, because no resource is replaced as a whole.
 *
 * ## Lists
 *
 * Every list answers the same envelope: `{"count", "next", "previous", "results"}`. `next` and `previous` are paths or `null`.
 *
 * | Query parameter | Meaning |
 * | --- | --- |
 * | `page` | The page number. Default `1`. |
 * | `page_size` | Items per page. Default `50`, maximum `200`. |
 * | `fields` | A comma list of the fields to return, for example `fields=id,stage`. |
 * | `omit` | A comma list of the fields to leave out. |
 * | `sort_by` | A comma list of fields. A `-` before a field sorts it in descending order, for example `sort_by=-createdAt`. |
 * | `search` | Text to find in the text fields that the list names. |
 * | `{field}` or `{field}__{lookup}` | A filter. Lookups: `in` (comma list), `contains`, `icontains`, `startswith`, `gt`, `gte`, `lt`, `lte`, `isnull`. Each list names its filters. |
 *
 * ## Fields
 *
 * - Field names are camelCase. A boolean starts with `is`, for example `isLocked`.
 * - A time is milliseconds since the epoch, in a field that ends with `At`, for example `createdAt`.
 * - Every item has `id` and `url`. `url` is the item's own path.
 * - Free text goes in the body, never in the query string.
 * - A response that a CLI prints has a `text` field in the operator's language.
 * - No path, field name or error code names a harness or an agent kind. A kind is only a value.
 *
 * ## Errors
 *
 * Every error answers `{"code", "error", "message", "detail"}`:
 *
 * - `code` is a number: the HTTP status times 1000, plus a number for the case, for example `404003`.
 * - `error` is the same case as a stable word, for example `unknown-pane`.
 * - `message` is text for people.
 * - `detail` is optional. For `400001 validation` it is a map from each bad field to a list of messages.
 *
 * A client branches on `code` or on `error`, never on `message`.
 *
 * ## Headers
 *
 * | Header | Direction | Meaning |
 * | --- | --- | --- |
 * | `X-Auth-Token` | request | The token, on TCP only. |
 * | `X-Request-Id` | both | The client may send one. The daemon makes one if it is missing, and always sends it back. |
 * | `Idempotency-Key` | request | On a `POST` that starts work. The daemon keeps each key for 10 minutes. A repeat starts nothing and gets the first answer. |
 * | `Content-Type: application/json` | both | Every body is JSON. |
 * | `Cache-Control: no-store` | response | On every answer. |
 * | `X-Api-Version` | response | `1`. |
 *
 * ## Middleware chain
 *
 * Every request goes through these steps, in this order:
 *
 * 1. **Request id.** Read or make `X-Request-Id`.
 * 2. **Access log.** Log the method, the path, the status, the time and the request id. Never log a body or a token.
 * 3. **Listener guard.** On TCP, check `Host` (`403001`) and `X-Auth-Token` (`401001`), except on `GET /api/v1/health/`. On the socket, do nothing.
 * 4. **Path.** Add a missing trailing `/`. Send the old `/v1/...` paths to their handlers for one release.
 * 5. **Body.** For a body, require JSON (`415001`), at most 64 KiB (`413001`), that parses (`400002`).
 * 6. **Idempotency.** For a `POST` that starts work and has a key, answer a repeat from memory.
 * 7. **Handler.** Check the body against the schema (`400001` with `detail`), then call one daemon command.
 * 8. **Error mapper.** Turn every refusal into the error shape. Turn anything else into `500001`, and log it with the request id.
 *
 * ## Old paths
 *
 * The `/v1/...` paths of the Desktop API and of `track/SW-settings-api` keep their old shapes for one release (MR 10
 * removes them). Each new operation names the old path it replaces.
 */
@service(#{ title: "tab-recap daemon API" })
@info(#{ version: "v1 (design)" })
@server("http://localhost", "API socket: <state>/api/api.sock. Unix socket, no token. Used by the CLI and the popups.")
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

/** The item's own path, for example `/api/v1/compactions/0193…/`. */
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

@doc("400001 validation (with `detail`), 400002 bad-request.")
model BadRequest {
  @statusCode status: 400;
  @body body: ApiError;
}
@doc("401001 unauthorized.")
model Unauthorized {
  @statusCode status: 401;
  @body body: ApiError;
}
@doc("404002 unknown-tab, 404003 unknown-pane, 404004 unknown-need, 404005 unknown-compaction, 404006 unknown-handoff, 404007 unknown-host, 404008 unknown-setting.")
model NotFound {
  @statusCode status: 404;
  @body body: ApiError;
}
@doc("409001 not-a-need, 409002 not-open, 409003 not-a-lane, 409004 typing-busy, 409005 blocked, 409006 handoff-refused, 409007 setup-busy, 409008 unsupported, 409009 idempotency-key-reused.")
model Conflict {
  @statusCode status: 409;
  @body body: ApiError;
}
@doc("503001 unavailable, 503002 daemon-stopping.")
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

/** The standard list query. */
model ListQuery {
  /** The page number. Default 1. */
  @query page?: int32 = 1;

  /** Items per page. Default 50, maximum 200. */
  @query page_size?: int32 = 50;

  /** A comma list of the fields to return. */
  @query fields?: string;

  /** A comma list of the fields to leave out. */
  @query omit?: string;

  /** A comma list of fields. `-` before a field sorts it in descending order. */
  @query sort_by?: string;
}

/** The one list envelope. */
model Page<T> {
  count: int32;

  /** The path of the next page, or `null`. */
  next: string | null;

  /** The path of the previous page, or `null`. */
  previous: string | null;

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

model Created<T> {
  @statusCode status: 201;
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

  /** The route groups this daemon serves, for example `settings`, `hosts`, `compactions`, `handoffs`. */
  features: string[];
}

model Daemon {
  url: ItemUrl;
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
  };
}

/** A recap host. */
model Host {
  id: "terminal" | "desktop";
  url: ItemUrl;

  /** The operator's switch for this host. */
  isOn: boolean;

  state: "connected" | "blind" | "off" | "blocked";

  /** The herdr socket the daemon follows for this host. */
  socket: string | null;

  /** After a change: `serving-other` when the other host keeps the daemon, `stopping` when both hosts are off. */
  daemon?: "serving" | "serving-other" | "stopping";

  text?: string;
}

/** One tab, as a row of the index. The full document is at the item path. */
model Tab {
  id: TabId;
  url: ItemUrl;
  host: "terminal" | "desktop";
  isColumnHidden: boolean;
  updatedAt: Millis;

  /** The other fields of the index row, unchanged. */
  ...Record<unknown>;
}

/** A lane: a pane with a recognised coding agent. Read-only. */
model Lane {
  id: PaneId;
  url: ItemUrl;
  tab: TabId;

  /** The registered kind, for example `codex`. Only a value. */
  kind: string;

  status: "working" | "idle" | "done" | "blocked" | "unknown";
}

/** A need: a fact in the `needs` section of a tab's recap. */
model Need {
  id: string;
  url: ItemUrl;
  tab: TabId;
  text: string;
  isOpen: boolean;
  createdAt: Millis;
}

model ClosedLane {
  id: PaneId;
  tab: TabId;
  closedAt: Millis;
}

model ColumnState {
  /** `null` for a collection action: one value per tab is not given. */
  tab: TabId | null;

  isColumnHidden: boolean;
  text: string;
}

union CompactionStage {
  "asking-note",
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

model CompactionCreate {
  tab: TabId;

  /** The lane. Without it, the daemon uses the focused lane of the tab. */
  pane?: PaneId;

  /** At most 280 characters. */
  note?: string;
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

model HandoffCreate {
  tab: TabId;
  from: PaneId;
  to: PaneId;
  note?: string;
  isRefreshFirst?: boolean = false;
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

  url: ItemUrl;

  /** The `config.env` name, for example `TAB_RECAP_LOCALE`. */
  env: string;

  kind: "choice" | "text" | "number";
  value: string;
  options: string[];

  /** A setting set in the environment cannot change here. */
  isLocked: boolean;

  /** Only for `locale`: the language in use. */
  effective?: string;
}

model SettingsSaved {
  results: Setting[];
  saved: string[];
  rejected: {
    id: string;
    why: "unknown" | "locked";
  }[];
  rewrites: string | null;
}

union EventTopic {
  "index",
  "tab",
  "notice",
  "compaction",
  "handoff",
  "settings",
  "hosts",
  "daemon",
}

model DaemonEvent {
  seq: int64;
  topic: EventTopic;
  tab: TabId | null;

  /** The compaction or handoff id, for those topics. */
  id: string | null;

  at: Millis;
}

model EventPage {
  ...Page<DaemonEvent>;

  /** The `startedAt` of the daemon. A new value means a new daemon. */
  epoch: Millis;

  /** `true` when the daemon no longer holds the asked seq. Reload everything. */
  isReset: boolean;
}

model AutocompactDecision {
  id: string;
  tab: TabId;
  pane: PaneId;
  decidedAt: Millis;
  ...Record<unknown>;
}

// ═════════════════════════════ daemon ═════════════════════════════

@tag("Daemon")
namespace DaemonRoutes {
  /**
   * The ping. It needs no token and answers no secret.
   *
   * **Changed (MR 2).** Old path: `GET /v1/health` (it answers `ok`, not `isOk`).
   *
   * **Used by:** the mod before each call. The CLI, to find an older daemon. `ensure`, to wait until a new daemon answers.
   */
  @summary("Health and features")
  @route("/api/v1/health/")
  @get
  @useAuth(NoAuth)
  op health(...RequestId): Health;

  /**
   * The daemon's status.
   *
   * **New (MR 4).**
   *
   * **Used by:** `tab-recap status`, `tab-recap-desktop status`. They no longer read lock files.
   */
  @summary("Get the daemon")
  @route("/api/v1/daemon/")
  @get
  op get(...RequestId): Daemon;

  /**
   * Restarts the daemon. The daemon answers first. Then a successor takes its place, as in the self-roll.
   * The successor starts the daemon when either host is on.
   *
   * **New (MR 4).** Open question Q2.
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
   * **New (MR 4).**
   *
   * **Used by:** `status`, `toggle`, `ensure`.
   */
  @summary("List hosts")
  @route("/api/v1/hosts/")
  @get
  op list(...RequestId, ...ListQuery): Page<Host>;

  /**
   * One recap host.
   *
   * **New (MR 4).**
   */
  @summary("Get a host")
  @route("/api/v1/hosts/{host}/")
  @get
  op get(...RequestId, @path host: "terminal" | "desktop"): Host | NotFound;

  /**
   * Switches a host on or off, or sets the herdr socket that the caller sees. With `isOn: false`, the daemon closes
   * that host's columns. It exits only when both hosts are off. Before it exits, it writes `daemon.stopping`.
   *
   * **New (MR 4).**
   *
   * **Used by:** `tab-recap start|stop|toggle` (host `terminal`), `tab-recap-desktop start|stop` (host `desktop`).
   * With no daemon, these commands write the switch file locally.
   */
  @summary("Change a host")
  @route("/api/v1/hosts/{host}/")
  @patch
  op update(
    ...RequestId,
    @path host: "terminal" | "desktop",
    @body change: { isOn?: boolean; socket?: string },
  ): Host | BadRequest | NotFound;
}

// ═════════════════════════════ tabs ═════════════════════════════

@tag("Tabs")
namespace TabRoutes {
  /**
   * Every tab.
   *
   * **Filters:** `host`, `isColumnHidden`, `updatedAt__gte`. **Search:** the tab's title.
   *
   * **Changed (MR 2).** Old path: `GET /v1/index` (it answers `{version, tabs}`).
   *
   * **Used by:** the mod (reload, 15 s tick, `index` events).
   */
  @summary("List tabs")
  @route("/api/v1/tabs/")
  @get
  op list(
    ...RequestId,
    ...ListQuery,
    @query host?: "terminal" | "desktop",
    @query isColumnHidden?: boolean,
    @query updatedAt__gte?: Millis,
    @query search?: string,
  ): Page<Tab>;

  /**
   * The tab's document (the GUI tab document, version 1).
   *
   * **Changed (MR 2).** Old path: `GET /v1/tabs/{tab}`.
   *
   * **Used by:** the mod. `tab-recap-desktop doc <tab>`.
   */
  @summary("Get a tab")
  @route("/api/v1/tabs/{tab}/")
  @get
  op get(...RequestId, @path tab: TabId): Record<unknown> | NotFound;

  /**
   * Recaps the tab now. A second refresh of the same tab joins the first.
   *
   * **Changed (MR 2).** Old path: `POST /v1/tabs/{tab}/refresh`. After MR 1 it calls the `refresh` command directly.
   *
   * **Used by:** `tab-recap refresh`, `tab-recap-desktop refresh`, the mod's refresh buttons, a pane's `r` key.
   */
  @summary("Refresh a tab")
  @route("/api/v1/tabs/{tab}/_/refresh/")
  @post
  op refresh(...RequestId, @path tab: TabId): Accepted<{ tab: TabId; isQueued: true }> | NotFound;

  /**
   * Holds or renews the 60 s open lease: someone looks at this tab. The daemon holds at most 256 leases (`429001`).
   *
   * **Changed (MR 2).** Old path: `PUT /v1/tabs/{tab}/open`.
   *
   * **Used by:** the mod, every 20 s while the tab is open.
   */
  @summary("Hold the open lease")
  @route("/api/v1/tabs/{tab}/_/lease/")
  @post
  op lease(...RequestId, @path tab: TabId): {
    tab: TabId;
    expiresAt: Millis;
  } | {
    @statusCode status: 429;
    @body body: ApiError;
  };

  /**
   * Drops the open lease.
   *
   * **Changed (MR 2).** Old path: `DELETE /v1/tabs/{tab}/open`.
   *
   * **Used by:** the mod, when it leaves the tab or closes the window.
   */
  @summary("Drop the open lease")
  @route("/api/v1/tabs/{tab}/_/drop-lease/")
  @post
  op dropLease(...RequestId, @path tab: TabId): { tab: TabId; expiresAt: null };

  /**
   * Opens the tab's expanded view as a herdr popup.
   *
   * **New (MR 4).**
   *
   * **Used by:** `tab-recap show`.
   */
  @summary("Open the expanded view")
  @route("/api/v1/tabs/{tab}/_/open-modal/")
  @post
  op openModal(...RequestId, @path tab: TabId): Accepted<{ tab: TabId; isOpened: true }> | NotFound;

  /**
   * Opens the setup modal over this tab.
   *
   * **New (MR 4).**
   *
   * **Used by:** `tab-recap configure` inside a tab.
   */
  @summary("Open the setup modal")
  @route("/api/v1/tabs/{tab}/_/open-setup/")
  @post
  op openSetup(...RequestId, @path tab: TabId): Accepted<{ tab: TabId; isOpened: true }> | NotFound | Conflict;

  /**
   * Opens the setup modal with no tab.
   *
   * **New (MR 4).**
   *
   * **Used by:** `tab-recap configure` outside a tab.
   */
  @summary("Open the setup modal (no tab)")
  @route("/api/v1/tabs/_/open-setup/")
  @post
  op openSetupAnywhere(...RequestId): Accepted<{ tab: null; isOpened: true }> | Conflict;
}

// ═════════════════════════════ columns ═════════════════════════════

@tag("Columns")
namespace ColumnRoutes {
  /**
   * Hides this tab's column. Recaps continue.
   *
   * **New (MR 4).**
   */
  @summary("Hide a tab's column")
  @route("/api/v1/tabs/{tab}/_/hide-column/")
  @post
  op hide(...RequestId, @path tab: TabId): ColumnState | NotFound;

  /**
   * Shows this tab's column again.
   *
   * **New (MR 4).**
   */
  @summary("Show a tab's column")
  @route("/api/v1/tabs/{tab}/_/show-column/")
  @post
  op show(...RequestId, @path tab: TabId): ColumnState | NotFound;

  /**
   * Flips this tab's column.
   *
   * **New (MR 4).** It replaces a `visibility` request row.
   *
   * **Used by:** `tab-recap column`.
   */
  @summary("Toggle a tab's column")
  @route("/api/v1/tabs/{tab}/_/toggle-column/")
  @post
  op toggle(...RequestId, @path tab: TabId): ColumnState | NotFound;

  /**
   * Hides every column.
   *
   * **New (MR 4).**
   */
  @summary("Hide every column")
  @route("/api/v1/tabs/_/hide-column/")
  @post
  op hideAll(...RequestId): ColumnState;

  /**
   * Shows every column.
   *
   * **New (MR 4).**
   */
  @summary("Show every column")
  @route("/api/v1/tabs/_/show-column/")
  @post
  op showAll(...RequestId): ColumnState;

  /**
   * Flips every column.
   *
   * **New (MR 4).**
   *
   * **Used by:** `tab-recap columns`.
   */
  @summary("Toggle every column")
  @route("/api/v1/tabs/_/toggle-column/")
  @post
  op toggleAll(...RequestId): ColumnState;
}

// ═════════════════════════════ lanes and needs ═════════════════════════════

@tag("Lanes")
namespace LaneRoutes {
  /**
   * The lanes of a tab. Read-only.
   *
   * **Filters:** `kind`, `kind__in`, `status`, `status__in`.
   *
   * **New (MR 4).** It answers open question Q6 with the smallest route.
   */
  @summary("List a tab's lanes")
  @route("/api/v1/tabs/{tab}/lanes/")
  @get
  op list(
    ...RequestId,
    @path tab: TabId,
    ...ListQuery,
    @query kind?: string,
    @query kind__in?: string,
    @query status?: string,
    @query status__in?: string,
  ): Page<Lane> | NotFound;

  /**
   * The closed lanes of a tab that a handoff can use as its source.
   *
   * **Filters:** `closedAt__gte`.
   *
   * **New (MR 4).**
   *
   * **Used by:** `tab-recap handoff --list-closed`.
   */
  @summary("List a tab's closed lanes")
  @route("/api/v1/tabs/{tab}/closed-lanes/")
  @get
  op closed(...RequestId, @path tab: TabId, ...ListQuery, @query closedAt__gte?: Millis): Page<ClosedLane> | NotFound;
}

@tag("Needs")
namespace NeedRoutes {
  /**
   * The needs of a tab.
   *
   * **Filters:** `isOpen`. **Search:** the need's text.
   *
   * **New (MR 4).**
   */
  @summary("List a tab's needs")
  @route("/api/v1/tabs/{tab}/needs/")
  @get
  op list(...RequestId, @path tab: TabId, ...ListQuery, @query isOpen?: boolean, @query search?: string): Page<Need> | NotFound;

  /**
   * One need.
   *
   * **New (MR 4).**
   */
  @summary("Get a need")
  @route("/api/v1/tabs/{tab}/needs/{id}/")
  @get
  op get(...RequestId, @path tab: TabId, @path id: string): Need | NotFound;

  /**
   * Closes a need that the operator settled outside the recap. There is no undo.
   *
   * **Changed (MR 2).** Old path: `POST /v1/tabs/{tab}/needs/{id}/answer`.
   *
   * **Used by:** the mod's "Mark done" button.
   */
  @summary("Answer a need by hand")
  @route("/api/v1/tabs/{tab}/needs/{id}/_/answer/")
  @post
  op answer(...RequestId, @path tab: TabId, @path id: string): Need | NotFound | Conflict;

  /**
   * Pastes the operator's text into the pane, then closes the need. This types into a lane.
   * A retry with the same `Idempotency-Key` types nothing.
   *
   * **Changed (MR 2, MR 4).** Old path: `POST /v1/tabs/{tab}/needs/{id}/reply?pane=&text=`. MR 4 also names this path in the
   * red-line rules of `tab-recap/CLAUDE.md`.
   *
   * **Used by:** the mod's need "Send" button.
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
  ): Accepted<Need> | BadRequest | NotFound | Conflict;
}

// ═════════════════════════════ compactions ═════════════════════════════

@tag("Compactions")
namespace CompactionRoutes {
  /**
   * Compactions, newest first by default.
   *
   * **Filters:** `tab`, `pane`, `origin`, `stage`, `stage__in`, `createdAt__gte`.
   *
   * **New (MR 4).**
   */
  @summary("List compactions")
  @route("/api/v1/compactions/")
  @get
  op list(
    ...RequestId,
    ...ListQuery,
    @query tab?: TabId,
    @query pane?: PaneId,
    @query origin?: "operator" | "auto" | "request",
    @query stage?: CompactionStage,
    @query stage__in?: string,
    @query createdAt__gte?: Millis,
  ): Page<Compaction>;

  /**
   * Starts a compaction of one lane. One compaction runs per lane: a second request answers the running one with stage
   * `joined`. With no note, when the setting asks for one, the daemon opens the compaction popup and answers
   * `asking-note`. A kind that is not compactable gets `409008 unsupported`.
   *
   * **New (MR 4).** Old paths: `POST /v1/tabs/{tab}/compact?pane=&note=`.
   *
   * **Used by:** `tab-recap compact [--note]`, the compaction popup, the mod's "Go" button.
   */
  @summary("Start a compaction")
  @route("/api/v1/compactions/")
  @post
  op create(...RequestId, ...IdempotencyKey, @body request: CompactionCreate): Accepted<Compaction> | BadRequest | NotFound | Conflict;

  /**
   * The guidance that a compaction with this body would send. It takes the same body as "Start a compaction", makes no
   * model call and writes nothing.
   *
   * **Changed (MR 4).** Old path: `GET /v1/tabs/{tab}/compact-message?pane=&note=`.
   *
   * **Used by:** the mod's compaction popover.
   */
  @summary("Preview a compaction")
  @route("/api/v1/compactions/_/preview/")
  @post
  op preview(...RequestId, @body request: CompactionCreate): CompactionPreview | BadRequest | NotFound | Conflict;

  /**
   * One compaction. With `wait`, it answers when the stage changes. After a restart, an unfinished compaction answers
   * `interrupted`.
   *
   * **New (MR 4).**
   */
  @summary("Get a compaction")
  @route("/api/v1/compactions/{id}/")
  @get
  op get(...RequestId, @path id: Uuid7, ...WaitQuery): Compaction | NotFound;
}

// ═════════════════════════════ handoffs ═════════════════════════════

@tag("Handoffs")
namespace HandoffRoutes {
  /**
   * Handoffs, newest first by default.
   *
   * **Filters:** `tab`, `from`, `to`, `state`, `state__in`, `createdAt__gte`.
   *
   * **New (MR 4).**
   */
  @summary("List handoffs")
  @route("/api/v1/handoffs/")
  @get
  op list(
    ...RequestId,
    ...ListQuery,
    @query tab?: TabId,
    @query from?: PaneId,
    @query to?: PaneId,
    @query state?: "queued" | "taken" | "answered" | "interrupted",
    @query state__in?: string,
    @query createdAt__gte?: Millis,
  ): Page<Handoff>;

  /**
   * Starts a handoff from one lane to another.
   *
   * **New (MR 4).** It replaces the `handoff` request row and the CLI's 500 ms poll of the `handoff_answer` table.
   *
   * **Used by:** `tab-recap handoff --from --to [--note] [--refresh] [--from-closed --closed-at]`.
   */
  @summary("Start a handoff")
  @route("/api/v1/handoffs/")
  @post
  op create(...RequestId, ...IdempotencyKey, @body request: HandoffCreate): Accepted<Handoff> | BadRequest | NotFound | Conflict;

  /**
   * The text that a handoff with this body would deliver. It takes the same body as "Start a handoff". `to` is optional
   * here. It reads the store and types into nothing.
   *
   * **Changed (MR 4).** Old path: `GET /v1/tabs/{tab}/handoff-message?from=&to=`.
   *
   * **Used by:** `tab-recap handoff --print`, the mod's "Copy handoff" button.
   */
  @summary("Preview a handoff")
  @route("/api/v1/handoffs/_/preview/")
  @post
  op preview(
    ...RequestId,
    @body request: {
      tab: TabId;
      from: PaneId;
      to?: PaneId;
      note?: string;
      closed?: ClosedSource;
    },
  ): HandoffPreview | BadRequest | NotFound | Conflict;

  /**
   * One handoff. With `wait`, it answers when the state changes.
   *
   * **New (MR 4).**
   *
   * **Used by:** `tab-recap handoff`, until `answered` or its deadline.
   */
  @summary("Get a handoff")
  @route("/api/v1/handoffs/{id}/")
  @get
  op get(...RequestId, @path id: Uuid7, ...WaitQuery): Handoff | NotFound;
}

// ═════════════════════════════ settings ═════════════════════════════

@tag("Settings")
namespace SettingRoutes {
  /**
   * Every setting. The `locale` setting also has `effective`.
   *
   * **Filters:** `kind`, `isLocked`. **Search:** the id and the env name.
   *
   * **Changed (MR 3).** Old path: `GET /v1/settings` (from `track/SW-settings-api`).
   *
   * **Used by:** the mod, the setup popup (MR 7), `tab-recap-desktop settings`, `tab-recap status`. With no daemon, the
   * CLI reads the settings locally.
   */
  @summary("List settings")
  @route("/api/v1/settings/")
  @get
  op list(...RequestId, ...ListQuery, @query kind?: "choice" | "text" | "number", @query isLocked?: boolean, @query search?: string): Page<Setting> | Unavailable;

  /**
   * One setting.
   *
   * **New (MR 4).**
   */
  @summary("Get a setting")
  @route("/api/v1/settings/{id}/")
  @get
  op get(...RequestId, @path id: string): Setting | NotFound;

  /**
   * Changes one setting. A locked setting gets `400001` with `detail.value`.
   *
   * **New (MR 4).**
   *
   * **Used by:** `tab-recap backend` (for one value).
   */
  @summary("Change a setting")
  @route("/api/v1/settings/{id}/")
  @patch
  op update(...RequestId, @path id: string, @body change: { value: string }): Setting | BadRequest | NotFound;

  /**
   * Saves several settings in one write. A setting that is unknown or locked comes back in `rejected`. That is not an
   * HTTP error. A changed language makes the daemon recap the open tabs again.
   *
   * **Changed (MR 3).** Old path: `PUT /v1/settings` with `{"set": {…}}` (from `track/SW-settings-api`). MR 3 makes it a
   * daemon command with no second store connection.
   *
   * **Used by:** the mod, the setup popup, `tab-recap-desktop settings set k=v…`, `tab-recap backend <id> <model>`.
   */
  @summary("Save several settings")
  @route("/api/v1/settings/_/save/")
  @post
  op save(...RequestId, @body request: { values: Record<string> }): SettingsSaved | BadRequest | Unavailable;
}

// ═════════════════════════════ events ═════════════════════════════

@tag("Events")
namespace EventRoutes {
  /**
   * One long-poll stream in the list envelope. An event says what changed. It does not carry the data, so the client
   * reads the resource again. `next` is the path to ask for the events after these.
   *
   * - Keep `epoch` and the last `seq`.
   * - A new `epoch` (a new daemon) or `isReset: true`: reload everything you show.
   *
   * **Filters:** `topic`, `topic__in`, `tab`.
   *
   * **Changed (MR 2, MR 8).** Old path: `GET /v1/events?since=&wait=`. Adds the topics `compaction`, `handoff`, `settings`,
   * `hosts`, `daemon` and the filters.
   *
   * **Used by:** the mod's feed. `tab-recap handoff` with `topic=handoff`.
   */
  @summary("Wait for events")
  @route("/api/v1/events/")
  @get
  op list(
    ...RequestId,

    /** Answer events after this seq. */
    @query since?: int64,

    ...WaitQuery,
    @query topic?: EventTopic,
    @query topic__in?: string,
    @query tab?: TabId,
  ): EventPage | BadRequest;
}

// ═════════════════════════════ autocompact ═════════════════════════════

@tag("Autocompact")
namespace AutocompactRoutes {
  /**
   * The autocompact decisions that `tab-recap autocompact` prints.
   *
   * **Filters:** `tab`, `pane`, `decidedAt__gte`.
   *
   * **New, only if open question Q7 makes it an operator command.** Until then, the command stays local and read-only.
   */
  @summary("List autocompact decisions")
  @route("/api/v1/autocompact-decisions/")
  @get
  op list(...RequestId, ...ListQuery, @query tab?: TabId, @query pane?: PaneId, @query decidedAt__gte?: Millis): Page<AutocompactDecision>;
}
