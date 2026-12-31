# Work packages: daemon-api

This file splits the change `daemon-api` into work packages. One builder agent builds one package. Each package is one merge
request with one changelog label. `packages.json` holds the same plan for the workflow script, with a full brief per package.

Paths are under `tab-recap/` unless they start with `desktop/`, `packages/`, `docs/`, `ci/` or `openspec/`.

## Base and rules for every package

- **Base.** `main` at `7b9f4d8b` (release 3.20.3) or later, plus the docs-only merge request of this OpenSpec change.
- **Branch.** `track/API-<id>-<slug>`. Note: `ci/check-track.ts` knows only the prefixes FND, ENG, PHB, STO, VIEW, HOOK, PANE,
  CI, UP, HOST and SW. A `track/API-` branch is "other", so `track-scope` does not check its files. It still refuses the locked
  files (`bun.lock`, `.gitlab-ci.yml`, `ci/tracks.json`). No package edits a locked file.
- **Setup.** Each builder works in its own git worktree. It runs `bun install --frozen-lockfile` first. Without it,
  `gates/run.sh` stops with NOT COVERED.
- **Gates.** From `tab-recap/`: `bash gates/run.sh lint` and `bash gates/run.sh test`. On this machine, set
  `TEST_HOST_LOCK=$HOME/.cache/herdr-plugins/test-host.lock` so gates in every worktree run one at a time. The lint gate includes the domain-types
  gate (`bash gates/domain-types.sh`, which runs `bun gates/bin/check-domain-types.ts` over `src/`). That gate refuses a raw
  `boolean`, `number` or `string` in a signature or an interface field under `src/`. Use the house value types (`Flag`, `Pid`,
  `Count`, `Text`, `NonEmptyText`, `Instant`, `Duration` and the brands). To see the findings, run
  `bun gates/bin/check-domain-types.ts --json`. A package that changes `packages/session-ledger/` also runs
  `bash gates/run.sh lint` and `bash gates/run.sh test` from `packages/session-ledger/`. OpenSpec: `openspec validate daemon-api --strict`.
- **Commits.** A builder commits on its own branch and never pushes. Imperative mood, scoped to the plugin, one logical
  change per commit (`CONTRIBUTING.md`). A user-visible change:
  `tab-recap: <what the operator now sees>`. An internal change: `tab-recap: no user-visible change; <what changed>`.
- **House rules** (`tab-recap/CLAUDE.md`, `.oxlintrc.json`, `.dependency-cruiser.cjs`). No comments in code. At most 250 lines
  in a file and 60 lines in a function. Every fallible result is a sum type. Only adapters write files. `src/wire/` imports only
  `src/wire/` and Node. `process.platform` only in `src/host/`. No identifier uses `summary`, `sidebar`, `panel`, `offset` or
  `worker`. Tests are in-process end-to-end tests on fakes: no test starts a real daemon or a real CLI process. No new runtime
  package. Only `adapters/herdr/agents.ts` names the herdr methods that type into a lane.
- **The wire exception file.** `src/wire/` may not import session-ledger, so its JSON types keep plain `string`, `number` and
  `boolean`. Each such field has one entry in `gates/domain-types-exceptions/API.json`, in the shape of `FND.json`:
  `{class: "contract", file, symbol, field, reason}`. API-0b makes the file. A later package that adds a field under
  `src/wire/api/` adds its entries to the same file.
- **Between waves.** A human gate. The coordinator pushes each branch and opens its merge request. The owner reviews and
  merges it. A wave starts only when `main` holds the `dependsOn` of its packages. A package with `landsAfter`
  rebases after that package merges and runs its gates again. R1 and R2 are human release steps.
- **Reviews.** A Sonnet reviewer reads every package. A package that touches stored rows, the live daemon's start, stop or
  restart, or a typing path also gets an Opus judge before it lands.

## The dependency graph

The workflow runs the waves in order. The packages in a wave run in parallel, at most 3 builders at once. "Merged" means
merged on `main`.

| Wave | Packages | Each needs merged first |
| --- | --- | --- |
| B1 (bootstrap) | API-0a, API-0b | the base |
| B2 (bootstrap) | API-0c, API-0d | API-0a and API-0b |
| 1 | API-2a, API-1, API-3a, API-R, API-6s | all of API-0 (API-2a lands after API-1) |
| 2 | API-3, API-2b, API-6e | API-3: API-1, API-2a, API-3a. API-2b: API-2a. API-6e: API-3a |
| 3 | API-5c, API-5a, API-4, API-5b | API-3 and API-2a. API-5c also API-R |
| 4 | API-6a, API-6b, API-7 | API-6a and API-6b: API-6e and their wave 3 routes. API-7: API-3, API-4, API-5a, API-5b, API-5c |
| 5 | API-6v | API-6a, API-6b, API-6s |
| release R1 | one plugin release | API-6v, API-7 |
| 6 | API-8 | R1 |
| release R2 | one plugin release | API-8 |
| 7 | API-9 | R2 |

```text
B1: 0a ─┬─ 0c ─┐
    0b ─┴─ 0d ─┴─ 1 ──────────┐
                  2a ─┬───────┼─ 3 ─┬─ 5c ──┐
                      └─ 2b   │     ├─ 5a ──┼─ 6a ─┐
                  3a ─────────┤     ├─ 4  ──┼─ 6b ─┼─ 6v ─┐
                      └─ 6e ──┘     └─ 5b ──┘  7 ──┴──────┴─ R1 ─ 8 ─ R2 ─ 9
                  R  ─────────────── (5c)
                  6s ─────────────── (6v)
```

**The critical path** is API-0b → API-0c and API-0d → API-2a → API-3 → API-5c → API-6b → API-6v → R1 → API-8 → R2 → API-9.
API-2a, API-3 and API-5c are the three large packages on it. The scheduler starts them first in their waves.

## The bootstrap: API-0

API-0 is the "initial work". It changes no behavior. It gives every later package the files it imports, so no builder
reads another package's branch. It is four small merge requests in two steps.

| Split | What | Merges before |
| --- | --- | --- |
| API-0a | The pure rename `src/adapters/desktop/api/` and `bus.ts` → `src/adapters/api/`. The daemon bus port with the 6 topics. The four nouns in `CONTEXT.md` | API-0c, API-0d |
| API-0b | The wire contract in `src/wire/api/`: route rows, JSON types, error table, features, command words, fallback rule, client types. The daemon command port and its full fake. The exception file `API.json` | API-0c, API-0d |
| API-0c | One stub file per daemon command under `src/daemon/commands/`. The `CommandDeps` type, and the `Wired` type out of `run-daemon.ts`. One daemon bus and one command set, built at start and not used yet | wave 1 |
| API-0d | One route file per group under `src/adapters/api/routes/` with today's 12 `/v1` routes in them, the error mapper, `ApiContext.commands`, the shared harness `apiWorld()` and the mod's `FakeApi` on the new paths | wave 1 |

## Seams: exact signatures

Each seam names its file, the package that makes it, and the packages that use it. A seam is frozen after its package merges.
A package that needs a change to a frozen seam stops and reports it. The coordinator then opens a small seam merge request.

### S1. Daemon bus port: `src/ports/daemon-events.ts` (API-0a)

Used by API-0c, API-0d, API-1, API-3, API-5b, API-5c. `DaemonBus` in `src/adapters/api/bus.ts` (today's `DesktopBus`,
renamed) implements it. The shape of a read stays today's shape. API-3 maps it to the wire. `changed` and `waitFor` are the
internal wake of design D7. They add no event to the ring and have no public topic. API-5c uses them for
`GET /api/v1/handoffs/{id}/?wait=`. API-0a writes them, with no producer.

```ts
import type { Count, Duration, Instant, NonEmptyText } from '@stateforge-labs/session-ledger';
import type { Flag } from '#src/recap/domain/gui-tab-parts.ts';
import type { ScopeId } from '#src/recap/domain/ids.ts';

export type EventTopic = 'index' | 'tab' | 'notice' | 'settings' | 'hosts' | 'daemon';

export interface DaemonEvent {
    readonly seq: Count;
    readonly topic: EventTopic;
    readonly tab: ScopeId | null;
    readonly at: Instant;
}

export interface EventRead {
    readonly seq: Count;
    readonly reset: Flag;
    readonly events: readonly DaemonEvent[];
}

export type WakeKind = 'handoff' | 'compaction';

export interface DaemonEvents {
    current(): Count;
    waiting(): Count;
    publish(topic: EventTopic, tab: ScopeId | null): void;
    since(seen: Count): EventRead;
    wait(seen: Count, hold: Duration, gone: AbortSignal): Promise<EventRead>;
    changed(kind: WakeKind, id: NonEmptyText): void;
    waitFor(kind: WakeKind, id: NonEmptyText, hold: Duration, gone: AbortSignal): Promise<Flag>;
    close(): void;
}
```

### S2. Wire contract: `src/wire/api/` (API-0b)

Used by every later package. It imports nothing outside `src/wire/` and Node. `src/wire/api/index.ts` re-exports every file.

`features.ts`:

```ts
export const FEATURES = ['daemon', 'hosts', 'tabs', 'lease', 'columns', 'needs', 'compactions', 'handoffs', 'settings', 'events'] as const;
export type Feature = (typeof FEATURES)[number];
export const API_PREFIX = '/api/v1/';
export const API_SOCKET_DIR = 'api';
export const API_SOCKET_FILE = 'api.sock';
export const HOLD_CAP_SECONDS = 28;
export const IDLE_TIMEOUT_SECONDS = 32;
export const BODY_CAP_BYTES = 65_536;
export const IDEMPOTENCY_TTL_MS = 600_000;
```

The rule for `features`: the daemon lists a group when it serves every route row of that group. Health is not a group.

`types.ts` (the JSON shapes of `api/main.tsp`, field for field):

```ts
export type Millis = number;
export type HostId = 'terminal' | 'desktop';
export type EventTopic = 'index' | 'tab' | 'notice' | 'settings' | 'hosts' | 'daemon';
export type CompactionStage = 'queued' | 'joined' | 'briefing' | 'compacting' | 'restoring' | 'compacted' | 'failed' | 'unconfirmed' | 'skipped' | 'interrupted';
export type CompactionOrigin = 'operator' | 'auto' | 'request';
export type HandoffState = 'queued' | 'taken' | 'answered' | 'interrupted';
export type HostState = 'connected' | 'blind' | 'off' | 'blocked';
export type DaemonState = 'serving' | 'stopping';
export type SlotName = 'hooks' | 'view' | 'roll' | 'timing' | 'agent';
export type SettingKind = 'choice' | 'multi' | 'text' | 'number';
export type AppliesOn = 'now' | 'restart';
export type RejectWhy = 'unknown' | 'locked' | 'invalid';

export interface ListOf<T> { readonly results: readonly T[] }
export interface HealthJson { readonly isOk: true; readonly version: 1; readonly plugin: string; readonly pid: number; readonly startedAt: Millis; readonly seq: number; readonly features: readonly Feature[] }
export interface DaemonJson { readonly pid: number; readonly plugin: string; readonly startedAt: Millis; readonly beatAt: Millis; readonly state: DaemonState; readonly slots: Readonly<Record<SlotName, 'on' | 'off'>> }
export interface HostJson { readonly id: HostId; readonly url: string; readonly isOn: boolean; readonly state: HostState; readonly socket: string | null; readonly daemon: DaemonState; readonly text: string }
export interface HostChangeJson { readonly isOn?: boolean; readonly socket?: string }
export interface TabRowJson { readonly id: string; readonly url: string; readonly host: HostId; readonly isColumnHidden: boolean; readonly updatedAt: Millis; readonly [extra: string]: unknown }
export interface LeaseJson { readonly tab: string; readonly expiresAt: Millis }
export interface ColumnStateJson { readonly tab: string | null; readonly isColumnHidden: boolean; readonly text: string }
export interface OpenedJson { readonly tab: string | null; readonly isOpened: true }
export interface NeedStateJson { readonly id: string; readonly tab: string; readonly isOpen: boolean }
export interface ReplyAskJson { readonly pane: string; readonly text: string }
export interface CompactionJson { readonly id: string; readonly url: string; readonly tab: string; readonly pane: string; readonly origin: CompactionOrigin; readonly stage: CompactionStage; readonly reason: string | null; readonly createdAt: Millis; readonly updatedAt: Millis; readonly text: string }
export interface CompactionAskJson { readonly tab: string; readonly pane?: string; readonly note?: string }
export interface CompactionStartJson extends ListOf<CompactionJson> { readonly isAskingNote: boolean; readonly text: string }
export interface CompactionPreviewJson { readonly tab: string; readonly pane: string; readonly laneKind: string; readonly text: string; readonly limit: 3000; readonly noteLimit: 280 }
export interface ClosedSourceJson { readonly pane: string; readonly closedAt: Millis }
export interface ClosedLaneJson { readonly pane: string; readonly tab: string; readonly closedAt: Millis }
export interface HandoffJson { readonly id: string; readonly url: string; readonly tab: string; readonly from: string; readonly to: string; readonly state: HandoffState; readonly outcome: string | null; readonly reason: string | null; readonly createdAt: Millis; readonly updatedAt: Millis; readonly text: string | null }
export interface HandoffAskJson { readonly tab: string; readonly from: string; readonly to: string; readonly note?: string; readonly isRefreshFirst?: boolean; readonly closed?: ClosedSourceJson }
export interface HandoffPreviewAskJson { readonly tab: string; readonly from: string; readonly to?: string; readonly note?: string; readonly closed?: ClosedSourceJson }
export interface HandoffPreviewJson { readonly tab: string; readonly from: string; readonly to: string | null; readonly text: string; readonly info: string | null }
export interface SettingJson { readonly id: string; readonly env: string; readonly kind: SettingKind; readonly value: string; readonly options: readonly string[]; readonly labels?: Readonly<Record<string, string>>; readonly isOtherAllowed?: boolean; readonly isLocked: boolean; readonly appliesOn: AppliesOn }
export interface SettingsJson extends ListOf<SettingJson> { readonly effectiveLocale: string }
export interface SettingsSavedJson extends SettingsJson { readonly saved: readonly string[]; readonly rejected: readonly { readonly id: string; readonly why: RejectWhy }[]; readonly isRewriting: boolean; readonly isRestartNeeded: boolean }
export type SettingsPatchJson = Readonly<Record<string, string>>;
export interface OpenEditorAskJson { readonly tab?: string }
export interface DaemonEventJson { readonly seq: number; readonly topic: EventTopic; readonly tab: string | null; readonly at: Millis }
export interface EventListJson extends ListOf<DaemonEventJson> { readonly seq: number; readonly epoch: Millis; readonly isReset: boolean }
```

`settings.ts`:

```ts
export const RESTART_ENVS: readonly string[];
export function appliesOnOf(env: string): AppliesOn;
```

`RESTART_ENVS` holds every `config.env` key that the daemon reads only at its start. It holds at least
`TAB_RECAP_AGENT_TOOLS`. The builder checks each key of `config.example.env` against the code that reads it.
This includes `TAB_RECAP_AGENT_TOOLS`, `TAB_RECAP_REVIEW_BY`, `TAB_RECAP_REVIEW_MODEL`, `TAB_RECAP_REVIEW_EFFORT`,
`TAB_RECAP_HOOKS_FEED` and `TAB_RECAP_REMOTE_GUI_DIR`, which are outside the setup modal on main.

`errors.ts`:

```ts
export type ErrorWord =
    | 'validation' | 'bad-request' | 'note-too-long' | 'reply-too-long' | 'empty-reply'
    | 'unauthorized' | 'bad-host'
    | 'not-found' | 'unknown-tab' | 'unknown-pane' | 'unknown-need' | 'unknown-compaction' | 'unknown-handoff' | 'unknown-host'
    | 'method-not-allowed'
    | 'not-a-need' | 'not-open' | 'not-a-lane' | 'typing-busy' | 'blocked' | 'handoff-refused' | 'setup-busy' | 'unsupported' | 'idempotency-key-reused'
    | 'payload-too-large' | 'unsupported-media-type' | 'too-many-leases'
    | 'internal' | 'unavailable' | 'daemon-stopping' | 'source-unavailable';
export type HttpStatus = 400 | 401 | 403 | 404 | 405 | 409 | 413 | 415 | 429 | 500 | 503;
export interface ErrorRow { readonly code: number; readonly error: ErrorWord; readonly status: HttpStatus }
export const ERROR_ROWS: readonly ErrorRow[];
export interface ApiErrorJson { readonly code: number; readonly error: ErrorWord; readonly message: string; readonly detail?: Readonly<Record<string, readonly string[]>> | string }
export function errorRow(word: ErrorWord): ErrorRow;
export function errorJson(word: ErrorWord, message: string, detail?: ApiErrorJson['detail']): ApiErrorJson;
```

The rows of `ERROR_ROWS`, in this order:

| Code | Word | Code | Word | Code | Word |
| --- | --- | --- | --- | --- | --- |
| 400001 | validation | 404005 | unknown-compaction | 409006 | handoff-refused |
| 400002 | bad-request | 404006 | unknown-handoff | 409007 | setup-busy |
| 400003 | note-too-long | 404007 | unknown-host | 409008 | unsupported |
| 400004 | reply-too-long | 405001 | method-not-allowed | 409009 | idempotency-key-reused |
| 400005 | empty-reply | 409001 | not-a-need | 413001 | payload-too-large |
| 401001 | unauthorized | 409002 | not-open | 415001 | unsupported-media-type |
| 403001 | bad-host | 409003 | not-a-lane | 429001 | too-many-leases |
| 404001 | not-found | 409004 | typing-busy | 500001 | internal |
| 404002 | unknown-tab | 409005 | blocked | 503001 | unavailable |
| 404003 | unknown-pane | | | 503002 | daemon-stopping |
| 404004 | unknown-need | | | 503003 | source-unavailable |

`main.tsp` numbers 400001, 400002, 401001, 403001, 404002 to 404007, the 409 rows, 429001, 500001, 503001 and 503002. The other
rows come from `main.tsp:70` (413001, 415001) and `spec.md` (404001), or are new in this plan (see "Not settled"). API-0b
adds the new rows to `api/main.tsp` and `api/openapi.yaml`.

`routes.ts`:

```ts
export type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';
export type OperationId =
    | 'health' | 'daemon.get' | 'daemon.restart' | 'hosts.list' | 'hosts.get' | 'hosts.update'
    | 'tabs.list' | 'tabs.get' | 'tabs.refresh' | 'tabs.openView' | 'lease.hold' | 'lease.end'
    | 'columns.toggle' | 'columns.toggleAll' | 'needs.answer' | 'needs.reply'
    | 'compactions.create' | 'compactions.preview' | 'compactions.get'
    | 'handoffs.create' | 'handoffs.get' | 'handoffs.preview' | 'handoffs.closedLanes'
    | 'settings.get' | 'settings.update' | 'settings.openEditor' | 'events.list';
export type CommandName =
    | 'refresh' | 'toggleColumn' | 'compact' | 'curate' | 'handoff' | 'answerNeed' | 'replyToNeed' | 'saveSettings'
    | 'changeHost' | 'restart' | 'openView' | 'openSettingsEditor'
    | 'daemon' | 'hosts' | 'settings' | 'compaction' | 'handoffById' | 'closedLanes' | 'previewCompaction' | 'previewHandoff';
export interface RouteRow {
    readonly id: OperationId;
    readonly method: Method;
    readonly path: string;
    readonly feature: Feature | null;
    readonly command: CommandName | null;
    readonly success: 200 | 202 | 204;
    readonly isHeld: boolean;
    readonly isIdempotent: boolean;
    readonly isOpen: boolean;
}
export const ROUTES: readonly RouteRow[];
export interface LegacyRow {
    readonly method: 'GET' | 'POST' | 'PUT' | 'DELETE';
    readonly path: string;
    readonly target: OperationId;
}
export const LEGACY_ROUTES: readonly LegacyRow[];
```

`ROUTES` has 27 rows, one per operation of `api/main.tsp`, with the path template as written there (`/api/v1/tabs/{tab}/_/refresh/`).
`isOpen` is true only for `health`. `isHeld` is true for `events.list` and `handoffs.get`. `isIdempotent` is true for
`compactions.create`, `handoffs.create` and `needs.reply`. `LEGACY_ROUTES` has the 14 method and path pairs of today's 12 `/v1`
routes, each with the operation that replaces it.

`ids.ts`: `export function isUuid7(text: string): boolean;` (plain wire code, no session-ledger import).

`fallback.ts` (the rule of design D10, pure):

```ts
export type FallbackReason = 'not-found' | 'missing-feature' | 'older-plugin';
export interface Probe { readonly status: number; readonly error: ErrorWord | null }
export function fallbackReason(probe: Probe | null, health: HealthJson | { readonly ok: true } | null, feature: Feature, clientPlugin: string): FallbackReason | null;
```

No health means no daemon: the answer is `null`, and the caller says "not running". An old health (`{ok: true}`, no `features`)
or a `features` list without the group gives `missing-feature`. A `plugin` older than the client gives `older-plugin`. A probe
with `404` and `not-found` gives `not-found`. Otherwise the answer is `null`.

`client-types.ts` (API-3a writes the client):

```ts
export type Endpoint = { readonly kind: 'socket'; readonly path: string } | { readonly kind: 'tcp'; readonly port: number; readonly token: string };
export interface Discovery { readonly port: number; readonly token: string; readonly pid: number; readonly startedAt: number; readonly socket?: string }
export type ApiAnswer<T> =
    | { readonly kind: 'ok'; readonly status: 200 | 202 | 204; readonly body: T; readonly requestId: string }
    | { readonly kind: 'refused'; readonly status: number; readonly body: ApiErrorJson; readonly requestId: string }
    | { readonly kind: 'down'; readonly why: 'no-daemon' | 'starting' | 'dropped' };
export interface CallOptions { readonly body?: unknown; readonly query?: Readonly<Record<string, string>>; readonly idempotencyKey?: string; readonly signal?: AbortSignal; readonly timeoutMs?: number }
export interface ApiClient {
    call<T>(id: OperationId, params: Readonly<Record<string, string>>, options?: CallOptions): Promise<ApiAnswer<T>>;
    health(): Promise<HealthJson | { readonly ok: true } | null>;
}
export type ClientFactory = (endpoint: Endpoint, fetcher?: typeof fetch) => ApiClient;
```

`words/` (the command-word table of design D8, one file per group so packages do not share a file):

```ts
export type WordKind = 'api' | 'local' | 'legacy';
export type WordGroup = 'tabs' | 'lifecycle' | 'work' | 'local';
export interface WordRoute { readonly kind: WordKind; readonly group: WordGroup; readonly feature: Feature | null }
export type TerminalWord = 'show' | 'compact' | 'handoff' | 'configure' | 'start' | 'startup' | 'ensure' | 'stop' | 'toggle' | 'status' | 'column' | 'columns' | 'refresh' | 'backend' | 'rollback' | 'eval' | 'autocompact' | 'hooks' | 'pane' | 'mcp';
export type DesktopWord = 'ensure' | 'start' | 'stop' | 'status' | 'refresh' | 'doc' | 'settings';
// words/tabs.ts      TABS_TERMINAL (show, column, columns, refresh, configure), TABS_DESKTOP (refresh, doc)
// words/lifecycle.ts LIFECYCLE_TERMINAL (start, startup, ensure, stop, toggle, status), LIFECYCLE_DESKTOP (ensure, start, stop, status)
// words/work.ts      WORK_TERMINAL (compact, handoff, backend), WORK_DESKTOP (settings)
// words/local.ts     LOCAL_TERMINAL (rollback, eval, autocompact, hooks, pane, mcp)
// words/index.ts
export const TERMINAL_WORDS: Readonly<Record<TerminalWord, WordRoute>>;
export const DESKTOP_WORDS: Readonly<Record<DesktopWord, WordRoute>>;
```

Each group file uses `satisfies Record<…, WordRoute>`, and `words/index.ts` spreads them with
`satisfies Record<TerminalWord, WordRoute>`. A new word then fails to compile until a group declares it. Every word starts as
`legacy`.

### S3. Daemon command port: `src/ports/daemon-commands.ts` (API-0b)

Used by API-0c, API-0d and every route and command package. The keys of `DaemonApiPort` are exactly `CommandName`.

```ts
import type { Duration, Instant, NonEmptyText, Text, Unknown } from '@stateforge-labs/session-ledger';
import type { Flag } from '#src/recap/domain/gui-tab-parts.ts';
import type { Pid } from '#src/recap/domain/pid.ts';
import type { CompactionId, HandoffId, ScopeId, SessionKey } from '#src/recap/domain/ids.ts';
import type { RecapHostName } from '#src/ports/recap-host.ts';
import type { AppliesOn, CompactionOrigin, CompactionStage, DaemonState, ErrorWord, HandoffState, HostState, RejectWhy, SettingKind, SlotName } from '#src/wire/api/index.ts';

export type Ok<T> = { readonly kind: 'ok'; readonly value: T };
export type Refused<R extends ErrorWord> = { readonly kind: 'refused'; readonly reason: R; readonly detail: Text | null };
export type CommandResult<T, R extends ErrorWord = never> = Ok<T> | Refused<R> | Unknown;
export type Answer<T, R extends ErrorWord = never> = Promise<CommandResult<T, R>>;

export type CurateMode = 'force-held-run' | 'facts-on-hand';
export interface RefreshView { readonly tab: ScopeId; readonly host: RecapHostName; readonly isQueued: Flag }
export interface ColumnView { readonly tab: ScopeId | null; readonly isColumnHidden: Flag; readonly text: Text }
export interface CurateView { readonly tab: ScopeId; readonly outcome: 'ran' | 'joined' }
export interface CompactionAskIn { readonly tab: ScopeId; readonly pane: SessionKey | null; readonly note: Text | null; readonly origin: CompactionOrigin }
export interface CompactionView { readonly id: CompactionId; readonly tab: ScopeId; readonly pane: SessionKey; readonly origin: CompactionOrigin; readonly stage: CompactionStage; readonly reason: Text | null; readonly createdAt: Instant; readonly updatedAt: Instant; readonly text: Text }
export interface CompactionStarted { readonly compactions: readonly CompactionView[]; readonly isAskingNote: Flag; readonly text: Text }
export interface CompactionPreviewView { readonly tab: ScopeId; readonly pane: SessionKey; readonly laneKind: Text; readonly text: Text }
export interface ClosedSourceIn { readonly pane: SessionKey; readonly closedAt: Instant }
export interface HandoffAskIn { readonly tab: ScopeId; readonly from: SessionKey; readonly to: SessionKey; readonly note: Text | null; readonly isRefreshFirst: Flag; readonly closed: ClosedSourceIn | null }
export interface HandoffPreviewAskIn { readonly tab: ScopeId; readonly from: SessionKey; readonly to: SessionKey | null; readonly note: Text | null; readonly closed: ClosedSourceIn | null }
export interface HandoffView { readonly id: HandoffId; readonly tab: ScopeId; readonly from: SessionKey; readonly to: SessionKey; readonly state: HandoffState; readonly outcome: Text | null; readonly reason: Text | null; readonly createdAt: Instant; readonly updatedAt: Instant; readonly text: Text | null }
export interface HandoffPreviewView { readonly tab: ScopeId; readonly from: SessionKey; readonly to: SessionKey | null; readonly text: Text; readonly info: Text | null }
export interface ClosedLaneView { readonly pane: SessionKey; readonly tab: ScopeId; readonly closedAt: Instant }
export interface NeedView { readonly id: NonEmptyText; readonly tab: ScopeId; readonly isOpen: Flag }
export interface ReplyAskIn { readonly tab: ScopeId; readonly need: NonEmptyText; readonly pane: SessionKey; readonly text: Text }
export interface HostChangeIn { readonly isOn: Flag | null; readonly socket: Text | null }
export interface HostView { readonly id: RecapHostName; readonly isOn: Flag; readonly state: HostState; readonly socket: Text | null; readonly daemon: DaemonState; readonly text: Text }
export interface DaemonView { readonly pid: Pid; readonly plugin: Text; readonly startedAt: Instant; readonly beatAt: Instant; readonly state: DaemonState; readonly slots: Readonly<Record<SlotName, 'on' | 'off'>> }
export interface OpenedView { readonly tab: ScopeId | null; readonly isOpened: Flag }
export interface SettingView { readonly id: NonEmptyText; readonly env: NonEmptyText; readonly kind: SettingKind; readonly value: Text; readonly options: readonly Text[]; readonly labels: ReadonlyMap<Text, Text> | null; readonly isOtherAllowed: Flag; readonly isLocked: Flag; readonly appliesOn: AppliesOn }
export interface SettingsView { readonly settings: readonly SettingView[]; readonly effectiveLocale: Text }
export interface SettingsSaveView extends SettingsView { readonly saved: readonly NonEmptyText[]; readonly rejected: readonly { readonly id: Text; readonly why: RejectWhy }[]; readonly isRewriting: Flag; readonly isRestartNeeded: Flag }

type CompactRefusal = 'note-too-long' | 'unknown-tab' | 'unknown-pane' | 'not-a-lane' | 'unsupported';
type NeedRefusal = 'unknown-tab' | 'unknown-need' | 'not-a-need' | 'not-open';

export interface DaemonCommands {
    refresh(tab: ScopeId): Answer<RefreshView, 'unknown-tab'>;
    toggleColumn(target: ScopeId | 'all'): Answer<ColumnView, 'unknown-tab'>;
    compact(ask: CompactionAskIn): Answer<CompactionStarted, CompactRefusal>;
    curate(tab: ScopeId, mode: CurateMode): Answer<CurateView, 'unknown-tab'>;
    handoff(ask: HandoffAskIn): Answer<HandoffView, 'note-too-long' | 'unknown-tab' | 'unknown-pane' | 'handoff-refused' | 'unsupported'>;
    answerNeed(tab: ScopeId, need: NonEmptyText): Answer<NeedView, NeedRefusal>;
    replyToNeed(ask: ReplyAskIn): Answer<NeedView, NeedRefusal | 'unknown-pane' | 'reply-too-long' | 'empty-reply' | 'typing-busy' | 'blocked' | 'unsupported'>;
    saveSettings(values: ReadonlyMap<NonEmptyText, Text>): Answer<SettingsSaveView>;
    changeHost(host: RecapHostName, change: HostChangeIn): Answer<HostView, 'validation' | 'daemon-stopping'>;
    restart(): Answer<DaemonView, 'daemon-stopping'>;
    openView(tab: ScopeId): Answer<OpenedView, 'unknown-tab'>;
    openSettingsEditor(tab: ScopeId | null): Answer<OpenedView, 'setup-busy'>;
}

export interface DaemonReads {
    daemon(): Answer<DaemonView>;
    hosts(): Answer<readonly HostView[]>;
    settings(): Answer<SettingsView>;
    compaction(id: CompactionId): Answer<CompactionView, 'unknown-compaction'>;
    handoffById(id: HandoffId, wait: Duration | null, gone: AbortSignal): Answer<HandoffView, 'unknown-handoff'>;
    closedLanes(tab: ScopeId): Answer<readonly ClosedLaneView[], 'unknown-tab'>;
    previewCompaction(ask: CompactionAskIn): Answer<CompactionPreviewView, CompactRefusal>;
    previewHandoff(ask: HandoffPreviewAskIn): Answer<HandoffPreviewView, 'note-too-long' | 'unknown-tab' | 'unknown-pane' | 'handoff-refused' | 'source-unavailable'>;
}

export interface DaemonApiPort extends DaemonCommands, DaemonReads {}
```

`CompactionId` and `parseCompactionId` already exist. `src/recap/domain/ids.ts` re-exports both from session-ledger, and
the parser returns a `Result`. The port uses them as they are. Every field of S3 uses a house value type, so the domain-types
gate needs no exception for this file. A `Flag` is `'yes' | 'no'`. The route files turn it into a JSON boolean.

### S4. The fake: `test/fakes/daemon-commands.ts` (API-0b)

Used by API-0d, API-3, API-4, API-5a, API-5b, API-5c, API-6e, API-6a, API-6b.

```ts
export type CommandKey = keyof DaemonApiPort;
export interface FakeCall { readonly name: CommandKey; readonly args: readonly unknown[] }
export interface FakeDaemonCommands extends DaemonApiPort {
    readonly calls: FakeCall[];
    answer<K extends CommandKey>(name: K, impl: DaemonApiPort[K]): void;
    callsOf(name: CommandKey): readonly FakeCall[];
}
export const FAKE_TAB: ScopeId;
export const FAKE_PANE: SessionKey;
export const FAKE_COMPACTION_ID: CompactionId;
export const FAKE_HANDOFF_ID: HandoffId;
export function fakeDaemonCommands(seed?: Partial<DaemonApiPort>): FakeDaemonCommands;
```

Every member has a default that answers `ok` with a fixed value built from the constants. `seed` and `answer` replace a member.

### S5. Command stubs: `src/daemon/commands/` (API-0c)

Used by API-1, API-2a, API-2b, API-4, API-5a, API-5b, API-5c.

```ts
// src/daemon/wired.ts — the interfaces Wired and Daemon move here from run-daemon.ts (Daemon is renamed DaemonCore)
export interface Wired extends Shared {
    readonly hosts: Hosts;
    readonly wanted: () => readonly RecapHostName[];
    readonly alias: Pidfile | null;
    readonly live: LiveFile;
    readonly daemonBus: DaemonEvents;
    readonly commands: DaemonApiPort;
}
export interface DaemonCore { readonly deps: DaemonDeps; readonly log: Logger; readonly pidfile: Pidfile }

// src/daemon/commands/deps.ts
export interface CommandDeps {
    readonly wired: () => Wired;
    readonly daemon: DaemonCore;
    readonly bus: DaemonEvents;
    readonly newId: () => NonEmptyText;
    readonly now: () => Instant;
    readonly log: (line: NonEmptyText) => void;
}
export type CommandMaker<K extends keyof DaemonApiPort> = (deps: CommandDeps) => DaemonApiPort[K];
export function unwired(): Unknown;

// src/daemon/commands/index.ts
export function daemonCommands(deps: CommandDeps): DaemonApiPort;
```

One file per member, each exporting one maker that answers `unwired()` until its package fills it:

| File | Maker | Filled by |
| --- | --- | --- |
| `refresh.ts` | `makeRefresh` | API-2a |
| `toggle-column.ts` | `makeToggleColumn` | API-2a |
| `compact.ts` | `makeCompact` | API-2a, then API-5c |
| `curate.ts` | `makeCurate` | API-2a, then API-2b |
| `handoff.ts` | `makeHandoff` | API-2a, then API-5c |
| `answer-need.ts` | `makeAnswerNeed` | API-2a |
| `reply-to-need.ts` | `makeReplyToNeed` | API-2a, then API-5c |
| `save-settings.ts` | `makeSaveSettings` | API-2a, then API-4 |
| `change-host.ts` | `makeChangeHost` | API-2a, then API-5a |
| `restart.ts` | `makeRestart` | API-2a, then API-5a |
| `open-view.ts` | `makeOpenView` | API-5b |
| `open-settings-editor.ts` | `makeOpenSettingsEditor` | API-4 |
| `read-daemon.ts` | `makeDaemon` | API-5a |
| `read-hosts.ts` | `makeHosts` | API-5a |
| `read-settings.ts` | `makeSettings` | API-4 |
| `read-compaction.ts` | `makeCompaction` | API-5c |
| `read-handoff.ts` | `makeHandoffById` | API-5c |
| `closed-lanes.ts` | `makeClosedLanes` | API-5c |
| `preview-compaction.ts` | `makePreviewCompaction` | API-5c |
| `preview-handoff.ts` | `makePreviewHandoff` | API-5c |

`run-daemon.ts` builds one `DaemonBus` and one `daemonCommands(...)` at start and puts them in `Wired`. Nothing uses them in
API-0c. The id maker wraps `Bun.randomUUIDv7()` as a `NonEmptyText`. It comes in through `newId`, so tests can fix it.

### S6. Route groups and the error mapper: `src/adapters/api/routes/` (API-0d)

Used by API-1, API-2a, API-3, API-4, API-5a, API-5b, API-5c, API-8.

```ts
// src/adapters/api/call.ts — ApiContext gains one optional field
export interface ApiContext { /* today's fields */ readonly commands?: DaemonApiPort; readonly groups?: readonly (Feature | 'health')[] }

// src/adapters/api/routes/types.ts
export type Verb = 'GET' | 'POST' | 'PUT' | 'DELETE';
export type RouteGroupName = Feature | 'health';
export type ErrorDetail = Text | ReadonlyMap<NonEmptyText, readonly Text[]>;
export const isVerb: (method: unknown) => method is Verb;
export interface RouteRequest {
    readonly params: ReadonlyMap<NonEmptyText, Text>;
    readonly query: URLSearchParams;
    readonly body: Text;
    readonly requestId: NonEmptyText;
    readonly listener: 'socket' | 'tcp';
    readonly idempotencyKey: NonEmptyText | null;
    readonly gone: AbortSignal;
}
export type RouteAnswer =
    | { readonly kind: 'json'; readonly status: 200 | 202; readonly body: Text }
    | { readonly kind: 'empty' }
    | { readonly kind: 'error'; readonly word: ErrorWord; readonly message: Text | null; readonly detail: ErrorDetail | null };
export type RouteHandler = (request: RouteRequest, context: ApiContext) => Promise<RouteAnswer>;
export interface LegacyRoute { readonly pattern: RegExp; readonly handlers: Readonly<Partial<Record<Verb, Handler>>> }
export interface GroupRoutes {
    readonly group: RouteGroupName;
    readonly handlers: Readonly<Partial<Record<OperationId, RouteHandler>>>;
    readonly legacy: readonly LegacyRoute[];
}

// src/adapters/api/routes/index.ts
export const groupsFor: (self: Pid) => readonly GroupRoutes[];
export const ROUTE_GROUPS: readonly GroupRoutes[]; // groupsFor(SYSTEM_PID)
export function servedFeatures(groups: readonly GroupRoutes[]): readonly Feature[];

// src/adapters/api/errors.ts
export function answerOf<T, R extends ErrorWord>(result: CommandResult<T, R>, ok: (value: T) => RouteAnswer): RouteAnswer;
export interface ErrorReply { readonly status: HttpStatus; readonly body: ApiErrorJson }
export function errorReply(word: ErrorWord, message: Text | null, detail: ErrorDetail | null): ErrorReply;
```

The group files are `health.ts`, `daemon.ts`, `hosts.ts`, `tabs.ts`, `lease.ts`, `columns.ts`, `needs.ts`, `compactions.ts`,
`handoffs.ts`, `settings.ts` and `events.ts`. In API-0d every `handlers` record is empty. Today's 12 routes move into the
`legacy` lists: health → `health.ts`, index, document and refresh → `tabs.ts`, open → `lease.ts`, answer and reply →
`needs.ts`, compact and compact-message → `compactions.ts`, handoff-message → `handoffs.ts`, settings → `settings.ts`, events →
`events.ts`. `dispatch` walks the legacy lists of `ROUTE_GROUPS`, so the behavior stays the same. `answerOf` turns `refused`
into its error word and `unknown` into `unavailable`.

As shipped in API-0d, to pass the domain-types and lint gates: `body` is the raw JSON text in a request and the serialized JSON
in a `json` answer, so a handler parses its body with a parser from `src/wire/api/` and serializes its answer itself. Path
parameters are a `ReadonlyMap`. `WorldReply.json()` answers `unknown`: a test narrows it with a parser or an assertion.
`ApiContext.groups` tells `dispatch` which groups the daemon serves.
Every package that builds or checks the tab document passes each lane's `machine` field through unchanged: present on a lane from another machine, absent on a local lane.

### S7. The harness: `test/support/api-world.ts` and the mod's `FakeApi` (API-0d)

Used by every route package, by API-6e, API-6a, API-6b, API-6v and API-7.

```ts
export type Listener = 'tcp' | 'socket';
export interface WorldCallOptions { readonly body?: string | object; readonly headers?: Readonly<Record<string, string>>; readonly token?: string | null; readonly host?: string; readonly signal?: AbortSignal }
export interface WorldReply { readonly status: number; readonly headers: Readonly<Record<string, string>>; readonly text: string; json(): unknown }
export interface WorldOptions { readonly commands?: Partial<DaemonApiPort>; readonly context?: Partial<ApiContext>; readonly groups?: readonly (Feature | 'health')[] }
export interface ApiWorld {
    readonly dir: string;
    readonly bus: DaemonEvents;
    readonly commands: FakeDaemonCommands;
    readonly clock: { at: number };
    readonly tcp: { readonly port: number; readonly token: string };
    readonly socket: string | null;
    readonly listeners: readonly Listener[];
    call(listener: Listener, method: string, path: string, options?: WorldCallOptions): Promise<WorldReply>;
    close(): Promise<void>;
}
export function apiWorld(options?: WorldOptions): Promise<ApiWorld>;
```

`apiWorld()` starts the router in the test process with the fake commands, on loopback TCP, and on a temporary unix socket once
API-3 adds it. Until then `socket` is `null` and `listeners` is `['tcp']`. `groups` serves only the named groups, so a test can
play an older daemon. `test/desktop-api-support.ts` stays and keeps its `startRig` and `call`.

`test/gui/support/fake-api.ts` gains a `mode: 'old' | 'new'` option. `old` (the default) is today's behavior. `new` answers the
`/api/v1/` paths with `X-Auth-Token`, and `health` with `isOk` and `features`.

## File ownership

Each file has one owner per wave. The packages of two waves edit a shared file in wave order, so a later package rebases on the
merged work. Inside one wave, no two packages own the same file, with the one exception below.

| File | Owner, per wave |
| --- | --- |
| `src/adapters/api/**` (moved from `src/adapters/desktop/api/`), `src/adapters/api/bus.ts`, `src/ports/daemon-events.ts` | B1 API-0a |
| `src/wire/api/**`, `src/ports/daemon-commands.ts`, `test/fakes/daemon-commands.ts`, `schema/daemon-api.v1.openapi.yaml` | B1 API-0b |
| `gates/domain-types-exceptions/API.json` (new) | B1 API-0b makes it. A later package that adds a field under `src/wire/api/` adds its own entries. They do this in wave order: API-3a in wave 1, API-3 in wave 2, API-9 in wave 7 |
| `src/daemon/commands/**`, `src/daemon/wired.ts` | B2 API-0c |
| `src/adapters/api/routes/**`, `src/adapters/api/errors.ts`, `src/adapters/api/call.ts`, `test/support/api-world.ts`, `test/gui/support/{fake-api,api}.ts` | B2 API-0d |
| `src/daemon/run-daemon.ts` | B2 API-0c, 1 API-1 (API-2a may edit only the call sites that hand `wired.commands` to callers, after API-1 merges), 6 API-8 |
| `src/adapters/api/call.ts`, `server.ts`, `start.ts`, `discovery.ts` | 1 API-1, 2 API-3, then frozen |
| `src/adapters/desktop/frontend.ts` | B1 API-0a (imports), 1 API-1 (`serveDesktopWith`, lines 125-132; bus at line 128). In wave 1 API-2a also changes `requests: store.requests` at line 115 inside `engineFor` (line 108). API-2a lands after API-1 and rebases |
| `src/daemon/hosts.ts`, `src/adapters/os/hosts-file.ts` | 1 API-1 (`hosts.ts`, the bus), 3 API-5a (the herdr socket of a running daemon) |
| `src/adapters/api/routes/tabs.ts` | B2 API-0d, 1 API-2a (legacy refresh only), 2 API-3, 3 API-5b, 6 API-8 |
| `src/adapters/api/routes/compactions.ts` | B2 API-0d, 1 API-2a (legacy compact only), 2 API-3, 3 API-5c, 6 API-8 |
| `src/adapters/api/routes/{needs,handoffs}.ts` | B2 API-0d, 2 API-3, 3 API-5c, 6 API-8 |
| `src/adapters/api/routes/{health,lease,events}.ts` | B2 API-0d, 2 API-3, 6 API-8 |
| `src/adapters/api/routes/settings.ts` | B2 API-0d, 2 API-3 (aliases only), 3 API-4, 6 API-8 |
| `src/adapters/api/routes/{daemon,hosts}.ts` | B2 API-0d, 3 API-5a |
| `src/adapters/api/routes/columns.ts` | B2 API-0d, 3 API-5b |
| `src/adapters/api/{router,listeners}.ts`, `src/adapters/api/middleware/*` (new) | 2 API-3, 3 API-5c (`middleware/idempotency.ts` only), 6 API-8 (`middleware/path.ts` only) |
| `src/daemon/commands/<file>.ts` | per the table of S5 |
| `src/daemon/commands/index.ts`, `src/daemon/commands/announce.ts` (new) | B2 API-0c, 3 API-5b |
| `src/adapters/desktop/engine.ts`, `src/daemon/view/intents.ts`, `src/daemon/slots/view.ts`, `src/daemon/autocompact.ts`, `src/recap/application/compact-requests.ts`, `src/recap/application/expanded-view.ts` | 1 API-2a |
| `packages/session-ledger/src/**` (the `Engine.curate` option) | 2 API-2b |
| `rules/recap-prompt-boundary.yml`, `rules/recap-never-types.yml`, their probes, `CLAUDE.md` | 1 API-R |
| `CONTEXT.md` | B1 API-0a, 2 API-3 (the **Desktop API** row) |
| `src/host/*`, `src/wire/paths.ts`, `src/daemon/view/server.ts`, `src/adapters/hooks/start.ts` (socket path limit) | 2 API-3 |
| `src/daemon/desktop-settings.ts`, `src/daemon/desktop-settings-model.ts`, `src/recap/application/setting-options.ts` | B1 API-0a (imports only), 3 API-4 |
| `src/daemon/slots/roll.ts`, `src/daemon/daemon-stop.ts`, `src/daemon/shutdown.ts` | 3 API-5a |
| `bin/ensure-daemon.ts` | 3 API-5a (the "either host" mode), 4 API-6a |
| `src/daemon/state.ts`, `src/daemon/host-events.ts` (new helper) | 3 API-5b (the `hosts` event). API-5a calls the exports of `state.ts` and does not edit it |
| `src/daemon/handoff.ts`, the ask-ledger adapter | 3 API-5c |
| `src/wire/api/{client,parse,match}.ts` | 1 API-3a |
| `bin/tab-recap.ts`, `bin/tab-recap-desktop.ts`, `bin/entry.ts`, `bin/api/connect.ts` | 2 API-6e |
| `bin/api/fallback.ts` | 2 API-6e, 6 API-8 |
| `src/wire/api/words/local.ts` | 2 API-6e (API-0b makes it) |
| `src/wire/api/words/{tabs,lifecycle}.ts` | 4 API-6a (API-0b makes them) |
| `bin/api/{tabs,lifecycle}.ts` | 4 API-6a (API-6e makes the stubs) |
| `bin/cli-actions.ts`, `bin/desktop-daemon.ts`, `bin/commands/status.ts`, `bin/desktop-document.ts` | 4 API-6a |
| `src/wire/api/words/work.ts` | 4 API-6b (API-0b makes it) |
| `bin/api/work.ts` | 4 API-6b (API-6e makes the stub) |
| `bin/compact.ts`, `bin/handoff.ts`, `bin/handoff-closed.ts`, `bin/set-backend.ts`, `bin/desktop-settings.ts`, `src/setup/run-setup.ts`, `src/compact/run-compact.ts`, `src/recap/application/handoff-request.ts` | 4 API-6b |
| `desktop/mods/tab-recap/{api,commands,settings,constants}.js` | 4 API-7, 6 API-8 |
| `docs/research/studies/<date>-cli-startup/**`, `docs/research/index.md`, `docs/research/findings.md` | 1 API-6s, 5 API-6v |
| `src/adapters/db/requests.ts`, `src/ports/requests.ts`, `src/adapters/db/import/import-rows.ts` | 6 API-8, 7 API-9 |
| `src/adapters/db/schema/026-drop-request.ts`, `src/adapters/db/schema/index.ts` | 7 API-9 |

**The two exceptions** are in wave 1, and both concern API-1 and API-2a. API-1 owns `src/daemon/run-daemon.ts` and
`src/adapters/desktop/frontend.ts`. API-2a builds in parallel but lands after API-1. It then rebases. In `run-daemon.ts` it
adds only the lines that hand `wired.commands` to its callers. In `frontend.ts` it changes only the `engineFor` call site, so
the desktop engine compacts through the command and not through `store.requests`.

**What main changed for API-1 and API-5a (3.20.0 to 3.20.3).** API-1 keeps the `RemoteRecaps` wiring through `publisherFor` and `publishing.stop()` in close.
API-5a reads `src/adapters/os/stop-request.ts`, `src/adapters/os/scope-spawn.ts`, `bin/ensure-scope.ts` and
`src/daemon/run-daemon.ts` (`StopCause`, `exitOf`; read only). The daemon may run as a systemd user service with
`Restart=on-failure`. An unasked SIGTERM exits 1. Every stop the API causes (host off, restart or roll) writes
`daemon.stopping` with the daemon's own pid through `markStopping` from `stop-request.ts` before it exits.
Use that helper; do not write a second marker helper. Keep the roll's existing `markStopping` call before SIGTERM.
The daemon must exit 0 so systemd does not start a second daemon. Keep `servicePid` and `awaitLiveHolder` in
`bin/ensure-daemon.ts` so the service pid comes from the lock holder. Acceptance: a restart through the API exits 0
and `stopAskOf` answers `asked`.

**Shared files already on main.** `main` already has the merged changes in `src/daemon/run-daemon.ts`, `daemon-deps.ts`,
`settings.ts`, `config-of.ts`, `slots.ts`, `slot-table.ts`, `bin/command-table.ts` (the `mcp` word), `CONTEXT.md`,
`config.example.env` (new keys), `src/adapters/hooks/start.ts` and `endpoint.ts`, and `src/wire/hooks/contract.ts`.
The `agent` slot is already on main. MR !616's changes in `desktop/mods/tab-recap/views/settings.js`,
`test/gui/settings.test.ts` and `test/gui/support/tree.ts` are also on main. Other shared files now on main are
`src/adapters/os/stop-request.ts`, `src/adapters/os/scope-spawn.ts`, `bin/ensure-scope.ts`,
`src/recap/application/remote-recaps.ts` and `src/recap/application/gui-remote-merge.ts`. Every package starts from a `main`
that holds all of these.

## The schedule under the cap of 3 builders

Gates run one at a time (`TEST_HOST_LOCK`). The order inside a wave puts the critical package first. Each wave is a barrier: the next wave starts only after the human gate merges its `dependsOn`.

| Step | Builders | Waits for |
| --- | --- | --- |
| 1 | API-0b, API-0a | the base |
| 2 | API-0c, API-0d | both merged |
| 3 | API-2a, API-1, API-3a | API-0 merged |
| 4 | API-R, API-6s (as API-1 and API-3a end) | a free builder |
| 5 | API-3, API-2b, API-6e | API-1, API-2a, API-3a merged |
| 6 | API-5c, API-5a, API-4 | API-3 merged (API-5c also API-R) |
| 7 | API-5b (as the first of step 6 ends) | a free builder |
| 8 | API-6b, API-6a, API-7 | wave 3 merged |
| 9 | API-6v | API-6a, API-6b merged |
| 10 | release R1 | API-6v, API-7 merged |
| 11 | API-8, then release R2, then API-9 (it also closes task group 11, the archive) | each release |

## Seams each package uses and gives

| Package | Uses | Gives |
| --- | --- | --- |
| API-0a | — | S1, `DaemonBus`, the moved `src/adapters/api/`, the four nouns |
| API-0b | — | S2, S3, S4, `API.json` |
| API-0c | S1, S3 | S5 |
| API-0d | S1, S2, S3, S4 | S6, S7 |
| API-1 | S1, S5, S6 | one bus and one API per daemon life, the API before the desktop host |
| API-2a | S3, S5, S6 | the ten command makers, the six callers on the port |
| API-2b | S3, S5 | the curate join and the `Engine.curate` option |
| API-3a | S2, S7 | `createClient`, `parseBody`, `matchRoute`, the contract test |
| API-R | — | the wider typing rule |
| API-6s | — | the start-up baseline numbers |
| API-3 | S1, S2, S6, S7, API-3a | both listeners, the middleware chain, 8 operations, the aliases, `features` |
| API-6e | S2, API-3a, S7 | `bin/entry.ts`, `bin/api/connect.ts`, `bin/api/fallback.ts`, group stubs |
| API-4 | S3, S5, S6, S7 | 3 settings operations |
| API-5a | S3, S5, S6, S7 | 5 daemon and host operations, the successor fix |
| API-5b | S1, S3, S5, S6, S7 | 3 column and view operations, 3 event topics |
| API-5c | S1, S3, S5, S6, S7 | 8 compaction, handoff and need operations, `Idempotency-Key` |
| API-6a | API-6e, S2, S7 | the tab and lifecycle words on the API |
| API-6b | API-6e, S2, S7 | the work words and the popups on the API |
| API-7 | S7 (`FakeApi`), the routes of API-4, API-5a, API-5b, API-5c | the mod on `/api/v1/` |
| API-6v | all of MR 6 | the dependency test, the after numbers |
| API-8 | everything | no rows, no aliases, no fallbacks |
| API-9 | API-8 | no `request` table |

## Who implements each of the 27 operations

| Package | Operations |
| --- | --- |
| API-3 | `health`, `tabs.list`, `tabs.get`, `tabs.refresh`, `lease.hold`, `lease.end`, `needs.answer`, `events.list` |
| API-4 | `settings.get`, `settings.update`, `settings.openEditor` |
| API-5a | `daemon.get`, `daemon.restart`, `hosts.list`, `hosts.get`, `hosts.update` |
| API-5b | `tabs.openView`, `columns.toggle`, `columns.toggleAll` |
| API-5c | `needs.reply`, `compactions.create`, `compactions.get`, `compactions.preview`, `handoffs.create`, `handoffs.get`, `handoffs.preview`, `handoffs.closedLanes` |

`main.tsp` says that MR 3 already serves `needs.reply`, `compactions.preview` and `handoffs.preview` on the new path. So API-3
mounts interim handlers for those three, with today's behavior. API-5c owns their final form.

## Risks to parallel work

| Risk | What the plan does |
| --- | --- |
| A seam is wrong, and a wave 3 package must change it | Seams are frozen. The builder stops and reports. The coordinator opens a small seam merge request, and the waiting packages rebase |
| API-1 and API-2a both need `run-daemon.ts` | API-0c puts the bus and the commands in `Wired` first. API-2a lands after API-1 and adds only call-site lines |
| The desktop engine needs the desktop fleet, but API-1 starts the API before the desktop host | API-1 binds the engine late. Engine routes answer `503001 unavailable` while the desktop host is off |
| Four packages add command logic | One file per command, created by API-0c. A package edits only its own files |
| Event producers live in other packages' commands | API-5b wraps the commands in `announce.ts`, so it edits no file of API-4 or API-5a |
| `src/daemon/state.ts` has 250 non-blank lines now | API-5b moves the host-change check into the new `src/daemon/host-events.ts` |
| The widened typing rule bites the desktop code that names `terminal.send` and `terminal.keys` | API-R allows that one adapter file, as the rule allows `adapters/herdr/agents.ts` |
| The domain-types gate refuses raw types in `src/` | S3, S5 and S6 use house value types. The wire keeps JSON types, each listed in `API.json` |
| The contract test reads `api/openapi.yaml`, which the archive (task 11.1) moves | API-0b copies it to `schema/daemon-api.v1.openapi.yaml`. The test reads the copy |
| `ci/tracks.json` lists the old `src/adapters/desktop/api/*` paths for the B lanes | `track/API-` branches are not checked. A later FND merge request updates the locked file |
| The 28 s hold test is slow | API-3 runs it once per listener, in parallel, with the real cap |
| Memory is tight | At most 3 builders. Gates run one at a time behind `TEST_HOST_LOCK` |

## Not settled

- **Error codes.** Settled in `api/main.tsp`. New: 400003 `note-too-long`, 400004 `reply-too-long`, 400005 `empty-reply`,
  405001 `method-not-allowed` and 503003 `source-unavailable`. The codes any request can get (401001, 403001, 404001,
  405001, 413001, 415001, 500001) are in one table in the introduction. Their words are today's `ApiFailure` words, plus
  `unsupported-media-type`.
- **Command names.** The plan uses the names of task 3.2 (`toggleColumn`, `changeHost`). Design D1 now uses them too.
- **The `agent` slot.** Settled: `Daemon.slots` in `api/main.tsp` has `agent`.
- **Changelog labels.** The plan gives the label of the migration row to the package that makes the change the row
  describes. The helper packages (API-0, API-2a, API-3a, API-R, API-6s, API-6v) get `changelog::internal`.
- **Branch prefix.** `track/API-` is not a known track. Add `API` to `ci/check-track.ts` and `ci/tracks.json` (an FND
  merge request) if the owner wants scope checks.
