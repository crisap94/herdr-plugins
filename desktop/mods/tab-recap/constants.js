export const MOD = "tab-recap";
export const ROLES = { chip: "chip", strip: "strip", column: "column", fleet: "fleet", brief: "brief", compact: "compact", resize: "resize" };
export const COLUMN_ID = "tab-recap-column";
export const DEFAULT_ROLE = ROLES.fleet;
export const SCENES = { fleet: "fleet", brief: "brief", settings: "settings" };
export const SETTINGS_STATE = { loading: "loading", refreshing: "refreshing", ready: "ready", failed: "failed" };
export const SETTINGS_FAIL = { down: "down", command: "command" };
export const FIELD_STATE = { saving: "saving", saved: "saved", error: "error", rejected: "rejected" };
export const SETTINGS_PLACEHOLDER = { groups: [4, 3] };
export const CONTROL = { toggle: "toggle", select: "select", dropdown: "dropdown", multi: "multi", number: "number", text: "text" };
export const SHORT_CHOICES = 5;
export const ALONE_PICKS = ["all", "focused"];
export const SWITCH_VALUES = ["on", "off"];
export const MODEL_PREFIX = "model.";
export const AUTO_LOCALE = "auto";
export const VIEWS = ["brief", "story", "timeline", "session"];
export const WINDOW = { key: MOD, kind: "window", width: 780, height: 620 };
export const WINDOW_MIN = { width: 520, height: 380 };
export const PRESETS = [{ width: 560, height: 420 }, { width: 780, height: 620 }, { width: 0.85, height: 0.85 }, { width: 1, height: 1 }];
export const RESIZE = { slop: 4, zoomMin: 0.5, zoomMax: 3, shareMin: 0.3, narrow: 640, short: 480, grip: 16, outline: 2 };

export const STATUS = { blocked: "blocked", done: "done", working: "working", idle: "idle", unknown: "unknown" };
export const STATUS_ORDER = [STATUS.blocked, STATUS.done, STATUS.working, STATUS.idle];
export const LANE_ORDER = [STATUS.blocked, STATUS.done, STATUS.working, STATUS.idle, STATUS.unknown];
export const SECTIONS = ["needs", "decisions", "done", "progress"];
export const FACT_SECTION = { needs: "needs", decisions: "decisions", done: "done", now: "progress" };
export const BREAK_KIND = { compacted: "compaction", switched: "session" };
export const BREAK_ICON = { compaction: "compress", session: "play" };
export const STEPS = ["briefing", "compacting", "restoring", "compacted"];
export const RUNNING_STAGES = ["briefing", "compacting", "restoring"];
export const STAGE = { compacted: "compacted", failed: "failed", unconfirmed: "unconfirmed", skipped: "skipped" };
export const FACT_STATE = { open: "open", closed: "closed" };
export const YES = "yes";
export const DOC_VERSIONS = [1, 2];
export const NEWER = "newer";

export const KEYS = {
  down: "down", up: "up", open: "enter", search: "/", compact: "c", refresh: "r", back: "escape", smaller: ["-", "minus"], bigger: ["=", "+", "equal", "plus"], resetSize: ["0"],
  views: ["1", "2", "3", "4"],
  blocked: ["control", "alt", "platform"],
};
export const ACTION = {
  down: "down", up: "up", open: "open", search: "search", compact: "compact", refresh: "refresh", back: "back", view: "view", smaller: "smaller", bigger: "bigger", resetSize: "resetSize",
};
export const FOOTER = [
  { keys: ["\u2191", "\u2193"], label: "move" },
  { keys: ["Enter"], label: "open" },
  { keys: [KEYS.search], label: "search" },
  { keys: ["1-4"], label: "views" },
  { keys: [KEYS.compact], label: "compact" },
  { keys: [KEYS.refresh], label: "refresh" },
  { keys: ["-", "=", "0"], label: "size" },
  { keys: ["Esc"], label: "back" },
];

export const COMMANDS = { ensure: "ensure", refresh: "refresh", stop: "stop", start: "start", settings: "settings", set: "set" };
export const SYSTEM = { printenv: "printenv", touch: "touch", rm: "rm", rmForce: "-f", opener: "xdg-open" };
export const ENV = { bin: "TAB_RECAP_BIN", state: "TAB_RECAP_STATE", lang: "LANG" };
export const DEFAULT_BIN = "tab-recap-desktop";
export const DEFAULT_STATE = ".local/state/herdr/plugins/tab-recap/desktop";
export const PATHS = { gui: "gui", index: "index.json", api: "api.json", marker: "open.", icons: "mods/tab-recap/icons/", extension: ".json" };
export const SAFE_TAB = /^[A-Za-z0-9%@_][\w.:%@-]*$/;
export const HC_SCOPE_PREFIX = "hc:";
export const WEB_URL = /^https?:\/\//;
export const URL_IN_TEXT = /\s*https?:\/\/\S+/g;
export const SHARED = { columnCache: "tab-recap.columnCache", rows: "tab-recap.rows", notified: "tab-recap.notified", popup: "tab-recap.popup", lang: "tab-recap.lang", size: "tab-recap.size", window: "tab-recap.window", handoff: "tab-recap.handoff", resizeEnd: "tab-recap.resize-end", settings: "tab-recap.settings" };
export const STORAGE = { seen: "tab-recap.seen" };

export const MS = { second: 1000, minute: 60000, hour: 3600000, day: 86400000 };
export const INTERVAL = { focus: 400, poll: 15000, marker: 20000, refreshMax: 8000, stageFresh: 600000, firstLook: 86400000, tick: 30000, copied: 2000, saved: 2500, debounce: 500, catcher: 15000, catchPoll: 100 };
export const HINT_DEFAULT = 40;
export const NOTE_MAX = 280;
export const BIN_COUNT = 32;
export const HOURS = 48;
export const AXIS_STEP_HOURS = 6;
export const HOVER_EVENTS = 4;
export const INDEX_LANES_MAX = 8;
export const REFRESH_ALL_MAX = 8;
export const ROW_STEPS = 2;
export const SPIN_MS = 1000;
export const ACTIONS_ENABLED = { compact: true, reply: true };
export const WRITING = "writing";
export const FULL = 100;

export const TINT = { pill: "29", need: "0f", needBorder: "8c", banner: "1a", bannerBorder: "59", hint: "99", ring: "4d", chip: "99" };
export const REWRITTEN = "rewritten";
export const NEED_CAP = 8;
export const FALLBACK_ZONE = "UTC";
export const CLOCK_PAD = 2;
export const CLOCK_FILL = "0";
export const LANGS = ["en", "es"];
export const DEFAULT_LANG = "en";
export const AUTO_LANG = "auto";
export const SYSTEM_LANG_PREFIX = { es: "es" };
export const DOC = { needs: "needs", decisions: "decisions", now: "now", done: "done", next: "next", links: "links", compacted: "compacted", switched: "switched" };
export const SECTION_TOKEN = { needs: "blocked", decisions: "violet", done: "done", progress: "working" };
export const NOTIFIED_KEEP = 50;
export const UNIT = { minHour: 60, minDay: 1440, secHour: 3600, secDay: 86400, hourDay: 24, thousand: 1000, million: 1000000, percent: 100, secMin: 60 };
export const STEP_STATE = { ok: "ok", now: "now", idle: "idle" };
export const ICON = { working: "working", refresh: "refresh" };

export const MODE = { api: "api", files: "files" };
export const API = { version: 1, origin: "http://127.0.0.1", token: /^[0-9a-f]{64}$/, portMax: 65536, attempts: 2, prefix: "/api/v1/", tokenHeader: "X-Auth-Token", keyHeader: "Idempotency-Key",
  feature: { daemon: "daemon" } };
export const HTTP = { get: "GET", post: "POST", put: "PUT", patch: "PATCH", del: "DELETE", badRequest: 400, unauthorized: 401, notFound: 404, conflict: 409, tooMany: 429, unavailable: 503, json: "application/json" };
export const ROUTE = { health: "/api/v1/health/", events: "/api/v1/events/", tabs: "/api/v1/tabs/", settings: "/api/v1/settings/", compactions: "/api/v1/compactions/", compactionPreview: "/api/v1/compactions/_/preview/",
  handoffPreview: "/api/v1/handoffs/_/preview/", restart: "/api/v1/daemon/_/restart/", desktopHost: "/api/v1/hosts/desktop/", refresh: "_/refresh/", lease: "lease/", needs: "needs/", answer: "_/answer/", reply: "_/reply/" };
export const TOPIC = { index: "index", tab: "tab", hosts: "hosts" };
export const API_TIMEOUT = { health: 2000, call: 10000, pollMargin: 5000 };
export const LONG_POLL = { wait: 25, backoffBase: 2000, backoffMax: 30000 };
export const ERR = { notOpen: "not-open", notNeed: "not-a-need", unknownTab: "unknown-tab", unknownNeed: "unknown-need", unknownPane: "unknown-pane", noteTooLong: "note-too-long", refused: "handoff-refused", typingBusy: "typing-busy", blocked: "blocked", replyTooLong: "reply-too-long", emptyReply: "empty-reply", unavailable: "unavailable", unsupported: "unsupported", notALane: "not-a-lane", sourceUnavailable: "source-unavailable" };
export const REASON = { closed: "closed", notNeed: "notNeed", unknownTab: "unknownTab", unknownNeed: "unknownNeed", unknownPane: "unknownPane", noteTooLong: "noteTooLong", refused: "refused", busy: "busy", blocked: "blocked", replyTooLong: "replyTooLong", emptyReply: "emptyReply", tooMany: "tooMany", down: "down", rejected: "rejected", failed: "failed", unsupported: "unsupported", notALane: "notALane", sourceUnavailable: "sourceUnavailable" };
export const NEED_PHASE = { idle: "idle", confirm: "confirm", pending: "pending" };
export const GUIDE = { loading: "loading", ready: "ready", error: "error", compact: "compact", handoff: "handoff", kind: { compact: "guidance", handoff: "handoff" } };
export const MESSAGE_LIMIT = 3000;
export const DETAIL_MAX = 90;
export const ELLIPSIS = "\u2026";
export const NAME = { max: 48, minCut: 24, markup: /[`*#>]/g, sentence: /^(.+?[.!?])(\s|$)/ };
export const NOT_FOUND = { [ERR.unknownTab]: REASON.unknownTab, [ERR.unknownPane]: REASON.unknownPane };
export const FENCE = "`";
