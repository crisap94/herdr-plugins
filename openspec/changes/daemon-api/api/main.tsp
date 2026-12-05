import "@typespec/http";
import "@typespec/openapi";

using Http;
using OpenAPI;

/**
 * The one API of the tab-recap daemon. Every client is a thin client of this API:
 *
 * - the two CLIs (`tab-recap`, `tab-recap-desktop`) and the plugin's actions and event,
 * - the setup and compaction popups,
 * - the herdr-app mod.
 *
 * The daemon is the only process that runs tab-recap's logic. It is also the only writer of the store.
 *
 * ## Two listeners, one router
 *
 * | Listener | Clients | Auth |
 * | --- | --- | --- |
 * | `<state>/api/api.sock` (unix, mode 0600) | CLI, popups | None. The file mode is the guard. |
 * | `127.0.0.1:<port>` (TCP, port in `api.json`) | herdr-app mod | `Authorization: Bearer <token from api.json>`. `GET /v1/health` needs no token. |
 *
 * The view panes keep `view.sock` and the agent hooks keep `hooks.sock`. They are not part of `/v1`.
 *
 * ## Conventions
 *
 * - **Versions.** All routes are under `/v1`. A change inside `/v1` only adds a route, an optional field or an error code.
 *   A client checks `features` in `GET /v1/health`, not a version number.
 * - **Errors.** Every error body is `{"error": "<code>", "detail"?: "<text>"}`. A client reads `error` only.
 * - **Accepted work.** A call that starts work answers `202`. A compaction and a handoff answer with an id.
 *   A client waits on that id with `?wait=<s>` (28 s at most).
 * - **Retries.** A `POST` that starts a compaction, a handoff or a need reply takes an `Idempotency-Key` header.
 *   The daemon keeps each key for 10 minutes. A repeat starts nothing and gets the first answer.
 * - **Words for people.** A response that a CLI prints has a `text` field in the operator's language.
 * - **No harness names.** No route, field name or error code names a harness or an agent kind. A kind is only a value.
 *
 * ## Status labels
 *
 * Each operation says **Today** (served now, unchanged), **Changed** (served now, gets an addition) or **New** (with the
 * merge request that adds it).
 *
 * ## How each command maps to the API
 *
 * | Command or caller | Today it | It becomes |
 * | --- | --- | --- |
 * | `tab-recap refresh`, `tab-recap-desktop refresh` | inserts a request row | `POST /v1/tabs/{tab}/refresh` |
 * | `tab-recap column` / `columns` | inserts a request row | `POST /v1/tabs/{tab}/column/toggle` / `POST /v1/columns/toggle` |
 * | `tab-recap compact [--note]`, compaction popup | opens a herdr popup, inserts a request row | `POST /v1/tabs/{tab}/compactions` |
 * | `tab-recap handoff …` | inserts a request row, polls the answer table | `POST /v1/handoffs`, then `GET /v1/handoffs/{id}?wait=25` |
 * | `tab-recap handoff --print` / `--list-closed` | reads the store | `GET /v1/tabs/{tab}/handoff-message` / `GET /v1/tabs/{tab}/closed-lanes` |
 * | `tab-recap show` / `configure` | calls herdr directly | `POST /v1/tabs/{tab}/modal` / `POST /v1/setup` |
 * | `tab-recap backend`, `tab-recap-desktop settings [set]`, setup popup | writes `config.env` | `GET` / `PUT /v1/settings` |
 * | `tab-recap start` / `stop` / `toggle` | writes the switch file, sends SIGTERM | `PUT /v1/hosts/terminal` (after `GET /v1/hosts` for `toggle`) |
 * | `tab-recap-desktop start` / `stop` | writes the switch file, sends SIGTERM | `PUT /v1/hosts/desktop` |
 * | `tab-recap status`, `tab-recap-desktop status` | reads lock files and `hosts.live.json` | `GET /v1/daemon`, `GET /v1/hosts`, `GET /v1/settings` |
 * | `tab-recap-desktop doc` | reads files or the store | `GET /v1/tabs/{tab}` |
 * | mod restart button | runs `stop`, `start`, `ensure` | `POST /v1/daemon/restart` |
 *
 * **These stay local** because they must work with no daemon, or they work on recorded data:
 *
 * - `ensure`, `startup`: start a daemon, then wait until `GET /v1/health` answers.
 * - `rollback`: needs the daemon stopped.
 * - `hooks install|uninstall`: edits the harness settings, not the store.
 * - `pane`: runs a relay pane, which uses `view.sock`.
 * - `eval`, `autocompact`, and the developer tools in `bin/`: read recorded data only.
 * - The no-daemon branches of `start`, `stop`, `toggle`, `status`, `backend` and `settings`.
 */
@service(#{ title: "tab-recap daemon API" })
@info(#{ version: "v1 (design)" })
@server("http://localhost", "API socket: <state>/api/api.sock. Unix socket, no token. Used by the CLI and the popups.")
@server(
  "http://127.0.0.1:{port}",
  "Loopback TCP. The port and the token are in api.json. Used by the herdr-app mod.",
  { port: string = "0" }
)
@useAuth(NoAuth | BearerAuth)
namespace TabRecapDaemon;

// ───────────────────────────── shared models ─────────────────────────────

/** Every error code the API can answer. */
union ErrorCode {
  "unauthorized",
  "bad-host",
  "not-found",
  "method-not-allowed",
  "payload-too-large",
  "bad-request",
  "internal",
  "unavailable",
  "unknown-tab",
  "unknown-pane",
  "unknown-need",
  "unknown-compaction",
  "unknown-handoff",
  "unknown-host",
  "not-a-need",
  "not-open",
  "not-a-lane",
  "note-too-long",
  "reply-too-long",
  "empty-reply",
  "typing-busy",
  "blocked",
  "handoff-refused",
  "too-many-leases",
  "setup-busy",
  "unsupported",
  "daemon-stopping",
}

/** The one error shape. */
@error
model ApiError {
  /** The code. A client branches on this field only. */
  error: ErrorCode;

  /** Text for people. A client does not parse it. */
  detail?: string;
}

model BadRequest {
  @statusCode status: 400;
  @body body: ApiError;
}
model Unauthorized {
  @statusCode status: 401;
  @body body: ApiError;
}
model NotFound {
  @statusCode status: 404;
  @body body: ApiError;
}
model Conflict {
  @statusCode status: 409;
  @body body: ApiError;
}
model Unavailable {
  @statusCode status: 503;
  @body body: ApiError;
}

/** A herdr tab id, as herdr gives it. */
scalar TabId extends string;

/** A herdr pane id, as herdr gives it. */
scalar PaneId extends string;

/** Milliseconds since the epoch. */
scalar Millis extends int64;

/** A UUIDv7. */
scalar Uuid7 extends string;

/** Starts work at most once per key, for 10 minutes. */
model IdempotencyKey {
  @header("Idempotency-Key") idempotencyKey?: string;
}

/** Waits for a change, at most 28 seconds. */
model WaitQuery {
  @query wait?: int32;
}

model Queued {
  queued: true;
}

// ───────────────────────────── daemon and hosts ─────────────────────────────

/** Recap hosts: the herdr TUI (`terminal`) and herdr-app (`desktop`). */
union RecapHostName {
  "terminal",
  "desktop",
}

model Health {
  ok: true;

  /** The API version. Stays `1` for all of `/v1`. */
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

model DaemonStatus {
  pid: int32;
  plugin: string;
  startedAt: Millis;

  /** The time of the last beat. The daemon beats once a second. */
  beatAt: Millis;

  state: "serving" | "stopping";

  /** The optional parts of the daemon. */
  slots: {
    hooks: "on" | "off";
    view: "on" | "off";
    roll: "on" | "off";
    timing: "on" | "off";
  };
}

model HostState {
  /** The operator's on/off switch for this host. */
  `switch`: "on" | "off";

  state: "connected" | "blind" | "off" | "blocked";

  /** The herdr socket the daemon follows for this host. */
  socket?: string;
}

model Hosts {
  terminal: HostState;
  desktop: HostState;
}

model HostChange {
  `switch`?: "on" | "off";

  /** The herdr socket that the caller sees. It replaces the write to `hosts.json`. */
  socket?: string;
}

model HostChanged {
  host: RecapHostName;
  `switch`: "on" | "off";
  state: "connected" | "blind" | "off" | "blocked";

  /** `serving-other`: the other host is on, so the daemon stays. `stopping`: both hosts are off, so the daemon exits. */
  daemon: "serving" | "serving-other" | "stopping";

  text: string;
}

@tag("Daemon and hosts")
namespace DaemonAndHosts {
  /**
   * The ping. It needs no token on either listener and answers no secret.
   *
   * **Changed (MR 2):** adds `plugin` and `features`.
   *
   * **Used by:** the mod before each call. The CLI, to find an older daemon. `ensure`, to wait until a new daemon answers.
   */
  @summary("Health and features")
  @route("/v1/health")
  @get
  @useAuth(NoAuth)
  op health(): Health;

  /**
   * The daemon's own status.
   *
   * **New (MR 4).**
   *
   * **Used by:** `tab-recap status` and `tab-recap-desktop status`. They no longer read lock files.
   */
  @summary("Daemon status")
  @route("/v1/daemon")
  @get
  op daemon(): DaemonStatus;

  /**
   * Restarts the daemon. The daemon answers first, then a successor takes its place, as in the self-roll.
   * The successor starts the daemon when either host is on.
   *
   * **New (MR 4).** Open question Q2.
   *
   * **Used by:** the mod's restart button (it replaces `exec stop`, `start`, `ensure`).
   */
  @summary("Restart the daemon")
  @route("/v1/daemon/restart")
  @post
  op restart(): {
    @statusCode status: 202;
    @body body: { restarting: true };
  } | Unavailable;

  /**
   * The switch and the state of each recap host.
   *
   * **New (MR 4).**
   *
   * **Used by:** `status`, `toggle`, `ensure` (to check that the daemon serves this host on this herdr socket).
   */
  @summary("List recap hosts")
  @route("/v1/hosts")
  @get
  op hosts(): Hosts;

  /**
   * Switches a host on or off, or tells the daemon which herdr socket the caller sees.
   * With the switch off, the daemon closes that host's columns. It exits only when both hosts are off.
   * Before it exits, it writes `daemon.stopping`.
   *
   * **New (MR 4).**
   *
   * **Used by:** `tab-recap start|stop|toggle` (host `terminal`), `tab-recap-desktop start|stop` (host `desktop`).
   * With no daemon, these commands write the switch file locally.
   */
  @summary("Switch a recap host")
  @route("/v1/hosts/{host}")
  @put
  op switchHost(@path host: RecapHostName, @body change: HostChange): HostChanged | BadRequest | NotFound;
}

// ───────────────────────────── tabs and columns ─────────────────────────────

model TabIndex {
  version: 1;

  /** One row per tab, as `gui/index.json` holds them. */
  tabs: Record<unknown>[];
}

model ColumnState {
  hidden: boolean;
  text: string;
}

@tag("Tabs")
namespace Tabs {
  /**
   * The index of every tab.
   *
   * **Today.**
   *
   * **Used by:** the mod (index reload, 15 s tick, `index` events).
   */
  @summary("List tabs")
  @route("/v1/index")
  @get
  op index(): TabIndex;

  /**
   * The tab's document (the GUI tab document, version 1).
   *
   * **Today.**
   *
   * **Used by:** the mod. `tab-recap-desktop doc <tab>` (it no longer builds the document from the store).
   */
  @summary("Get a tab's document")
  @route("/v1/tabs/{tab}")
  @get
  op document(@path tab: TabId): Record<unknown> | NotFound;

  /**
   * Recaps the tab now. A second refresh of the same tab is coalesced.
   *
   * **Today.** After MR 1 it calls the `refresh` command directly. There is no request row and no 1 s wait.
   *
   * **Used by:** `tab-recap refresh`, `tab-recap-desktop refresh`, the mod's refresh buttons, a pane's `r` key.
   */
  @summary("Recap a tab now")
  @route("/v1/tabs/{tab}/refresh")
  @post
  op refresh(@path tab: TabId): {
    @statusCode status: 202;
    @body body: Queued;
  } | BadRequest;

  /**
   * Holds or renews the 60 s open lease: someone looks at this tab. The daemon holds at most 256 leases.
   *
   * **Today.**
   *
   * **Used by:** the mod, every 20 s while the tab is open.
   */
  @summary("Hold the open lease")
  @route("/v1/tabs/{tab}/open")
  @put
  op lease(@path tab: TabId): {
    @statusCode status: 204;
  } | {
    @statusCode status: 429;
    @body body: ApiError;
  };

  /**
   * Drops the open lease.
   *
   * **Today.**
   *
   * **Used by:** the mod, when it leaves the tab or closes the window.
   */
  @summary("Drop the open lease")
  @route("/v1/tabs/{tab}/open")
  @delete
  op release(@path tab: TabId): {
    @statusCode status: 204;
  };

  /**
   * Opens the tab's expanded view as a herdr popup.
   *
   * **New (MR 4).**
   *
   * **Used by:** `tab-recap show` (the CLI no longer imports a herdr client).
   */
  @summary("Open the expanded view")
  @route("/v1/tabs/{tab}/modal")
  @post
  op modal(@path tab: TabId): {
    @statusCode status: 202;
    @body body: { opened: true };
  } | NotFound;

  /**
   * Opens the setup modal.
   *
   * **New (MR 4).**
   *
   * **Used by:** `tab-recap configure`.
   */
  @summary("Open the setup modal")
  @route("/v1/setup")
  @post
  op setup(@body request: { tab?: TabId }): {
    @statusCode status: 202;
    @body body: { opened: true };
  } | Conflict;
}

@tag("Columns")
namespace Columns {
  /**
   * Hides or shows this tab's column. Recaps continue.
   *
   * **New (MR 4).**
   */
  @summary("Set a tab's column")
  @route("/v1/tabs/{tab}/column")
  @put
  op setColumn(@path tab: TabId, @body request: { hidden: boolean }): ColumnState | NotFound;

  /**
   * Flips this tab's column.
   *
   * **New (MR 4).**
   *
   * **Used by:** `tab-recap column` (it replaced a `visibility` request row).
   */
  @summary("Toggle a tab's column")
  @route("/v1/tabs/{tab}/column/toggle")
  @post
  op toggleColumn(@path tab: TabId): ColumnState | NotFound;

  /**
   * Hides or shows every column.
   *
   * **New (MR 4).**
   */
  @summary("Set every column")
  @route("/v1/columns")
  @put
  op setColumns(@body request: { hidden: boolean }): ColumnState;

  /**
   * Flips every column.
   *
   * **New (MR 4).**
   *
   * **Used by:** `tab-recap columns`.
   */
  @summary("Toggle every column")
  @route("/v1/columns/toggle")
  @post
  op toggleColumns(): ColumnState;
}

// ───────────────────────────── needs ─────────────────────────────

@tag("Needs")
namespace Needs {
  /**
   * Closes a need that the operator settled outside the recap. There is no undo.
   *
   * **Today.**
   *
   * **Used by:** the mod's "Mark done" button.
   */
  @summary("Answer a need by hand")
  @route("/v1/tabs/{tab}/needs/{id}/answer")
  @post
  op answer(@path tab: TabId, @path id: string): {
    @body body: { answered: true; id: string };
  } | NotFound | Conflict;

  /**
   * Pastes the operator's text into the pane, then closes the need. This types into a lane.
   *
   * **Changed (MR 4):** the text moves to the body, the query form stays. Adds `Idempotency-Key`, so a retry types
   * once. MR 4 also names this path in the red-line rules of `tab-recap/CLAUDE.md`.
   *
   * **Used by:** the mod's need "Send" button.
   */
  @summary("Reply to a need")
  @route("/v1/tabs/{tab}/needs/{id}/reply")
  @post
  op reply(
    @path tab: TabId,
    @path id: string,
    ...IdempotencyKey,
    @body request: { pane: PaneId; text: string },
  ): {
    @statusCode status: 202;
    @body body: { replied: true; id: string };
  } | BadRequest | NotFound | Conflict;
}

// ───────────────────────────── compactions ─────────────────────────────

/** The stages of a compaction. The last row of names are terminal. */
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
  tab: TabId;
  pane: PaneId;
  origin: "operator" | "auto" | "request";
  stage: CompactionStage;

  /** The reason of a `failed` or `skipped` stage. */
  reason?: string;

  text: string;
}

@tag("Compactions")
namespace Compactions {
  /**
   * The guidance the engine would send for this lane. It makes no model call and writes nothing.
   *
   * **Today.** Adds `laneKind` (design D15).
   *
   * **Used by:** the mod's compaction popover.
   */
  @summary("Preview the compact message")
  @route("/v1/tabs/{tab}/compact-message")
  @get
  op compactMessage(@path tab: TabId, @query pane: PaneId, @query note?: string): {
    kind: "guidance";
    `model`: false;
    text: string;
    limit: 3000;
    noteLimit: 280;

    /** The registered kind of the lane, for example `codex`. Only a value. */
    laneKind: string;
  } | BadRequest | NotFound;

  /**
   * Starts a compaction of one lane. One compaction runs per lane: a second request is `joined`.
   * With no note, when the setting asks for one, the daemon opens the compaction popup and answers `asking-note`.
   * A kind that is not compactable gets `409 unsupported`.
   *
   * **New (MR 4).** It replaces the query form `POST /v1/tabs/{tab}/compact`, which stays as an alias.
   *
   * **Used by:** `tab-recap compact [--note]`, the compaction popup, the mod's "Go" button.
   */
  @summary("Start a compaction")
  @route("/v1/tabs/{tab}/compactions")
  @post
  op start(
    @path tab: TabId,
    ...IdempotencyKey,
    @body request: { pane?: PaneId; note?: string },
  ): {
    @statusCode status: 202;
    @body body: Compaction;
  } | BadRequest | NotFound | Conflict;

  /**
   * The compaction's current stage. With `wait`, it answers when the stage changes.
   * After a restart, an unfinished compaction answers `interrupted`.
   *
   * **New (MR 4).**
   */
  @summary("Get a compaction")
  @route("/v1/compactions/{id}")
  @get
  op get(@path id: Uuid7, ...WaitQuery): Compaction | NotFound;

  /**
   * The old form, with the pane and the note in the query.
   *
   * **Today. Deprecated** inside `/v1`.
   */
  @summary("Start a compaction (old form)")
  @route("/v1/tabs/{tab}/compact")
  @post
  op legacyCompact(@path tab: TabId, @query pane: PaneId, @query note?: string): {
    @statusCode status: 202;
    @body body: Queued;
  } | BadRequest | NotFound;
}

// ───────────────────────────── handoffs ─────────────────────────────

model ClosedSource {
  pane: PaneId;
  closedAt: Millis;
}

model Handoff {
  id: Uuid7;
  state: "queued" | "taken" | "answered" | "interrupted";

  /** Set when `state` is `answered`. */
  outcome?: string;

  reason?: string;
  text?: string;
}

@tag("Handoffs")
namespace Handoffs {
  /**
   * The handoff text, read from the store. It types into nothing.
   *
   * **Changed (MR 4):** adds `note` and the closed source.
   *
   * **Used by:** `tab-recap handoff --print`, the mod's "Copy handoff" button.
   */
  @summary("Preview the handoff text")
  @route("/v1/tabs/{tab}/handoff-message")
  @get
  op handoffMessage(
    @path tab: TabId,
    @query from: PaneId,
    @query to?: PaneId,
    @query note?: string,
    @query closedAt?: Millis,
  ): {
    kind: "handoff";
    text: string;
    info?: string;
  } | NotFound | Conflict;

  /**
   * The closed lanes of a tab that a handoff can use as its source.
   *
   * **New (MR 4).**
   *
   * **Used by:** `tab-recap handoff --list-closed`.
   */
  @summary("List closed lanes")
  @route("/v1/tabs/{tab}/closed-lanes")
  @get
  op closedLanes(@path tab: TabId): {
    lanes: ClosedSource[];
    text: string;
  } | NotFound;

  /**
   * Starts a handoff from one lane to another.
   *
   * **New (MR 4).** It replaces the `handoff` request row and the CLI's 500 ms poll of the `handoff_answer` table.
   *
   * **Used by:** `tab-recap handoff --from --to [--note] [--refresh] [--from-closed --closed-at]`.
   */
  @summary("Start a handoff")
  @route("/v1/handoffs")
  @post
  op start(
    ...IdempotencyKey,
    @body request: {
      tab: TabId;
      from: PaneId;
      to: PaneId;
      note?: string;
      refreshFirst: boolean;
      closed?: ClosedSource;
    },
  ): {
    @statusCode status: 202;
    @body body: Handoff;
  } | BadRequest | NotFound | Conflict;

  /**
   * The handoff's current state. With `wait`, it answers when the state changes.
   *
   * **New (MR 4).**
   *
   * **Used by:** `tab-recap handoff`, until `answered` or its deadline.
   */
  @summary("Get a handoff")
  @route("/v1/handoffs/{id}")
  @get
  op get(@path id: Uuid7, ...WaitQuery): Handoff | NotFound;
}

// ───────────────────────────── settings ─────────────────────────────

model SettingView {
  id: string;
  env: string;
  kind: "choice" | "text" | "number";
  value: string;
  options: string[];
  locked: boolean;
}

model Settings {
  locale: {
    setting: string;
    effective: string;
  };
  settings: SettingView[];
}

model SettingsSaved {
  ...Settings;
  saved: string[];
  rejected: {
    id: string;
    why: "unknown" | "locked";
  }[];
  rewrites?: string;
}

@tag("Settings")
namespace SettingsRoutes {
  /**
   * The settings, with the same JSON as `tab-recap-desktop settings`.
   *
   * **New** (decided on `track/SW-settings-api`).
   *
   * **Used by:** the mod, the setup popup (MR 7), `tab-recap-desktop settings`, `tab-recap status`.
   * With no daemon, the CLI reads the settings locally.
   */
  @summary("Read settings")
  @route("/v1/settings")
  @get
  op read(): Settings | Unavailable;

  /**
   * Saves settings. A setting that is unknown or locked comes back in `rejected`. That is not an HTTP error.
   * A changed language makes the daemon recap the open tabs again.
   *
   * **New** (decided on `track/SW-settings-api`). MR 3 makes it a daemon command with no second store connection.
   *
   * **Used by:** the mod, the setup popup, `tab-recap-desktop settings set`, `tab-recap backend`.
   */
  @summary("Save settings")
  @route("/v1/settings")
  @put
  op save(@body request: { set: Record<string> }): SettingsSaved | BadRequest | Unavailable;
}

// ───────────────────────────── events ─────────────────────────────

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

@tag("Events")
namespace Events {
  /**
   * One long-poll stream. An event says what changed. It does not carry the data, so the client reads the resource again.
   *
   * - Keep the answered `seq` and `epoch`.
   * - A new `epoch` (a new daemon) or `reset: true` (the ring lost that seq): reload everything you show.
   *
   * **Changed (MR 8):** adds the topics `compaction`, `handoff`, `settings`, `hosts`, `daemon` and the `topics` filter.
   *
   * **Used by:** the mod's feed. `tab-recap handoff` with `topics=handoff`.
   */
  @summary("Wait for events")
  @route("/v1/events")
  @get
  op events(
    @query since?: int64,
    ...WaitQuery,

    /** A comma list of topics, for example `compaction,handoff`. */
    @query topics?: string,
  ): {
    seq: int64;

    /** The `startedAt` of the daemon. */
    epoch: Millis;

    reset: boolean;
    events: DaemonEvent[];
  } | BadRequest;
}

// ───────────────────────────── autocompact ─────────────────────────────

@tag("Autocompact")
namespace Autocompact {
  /**
   * The autocompact decisions listing that `tab-recap autocompact` prints.
   *
   * **New, only if open question Q7 makes it an operator command.** Until then, the command stays local and read-only.
   */
  @summary("List autocompact decisions")
  @route("/v1/autocompact")
  @get
  op decisions(@query limit?: int32): {
    style: string;
    decisions: Record<unknown>[];
    costUsd: float64;
    text: string;
  };
}
