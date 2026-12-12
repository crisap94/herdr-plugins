# `tab-recap/` — a recap column on the right of every tab with a coding agent

**Read [`CONTEXT.md`](CONTEXT.md) first.** It is the vocabulary, and `rules/recap-vocabulary.yml`
rejects its banned synonyms in any identifier. The layering is deliberate: a pure fold,
sum-typed ports, one adapter per port.

## How the plugin runs

herdr compiles the plugin at install into one Bun binary, `dist/tab-recap`, and every command, event, action and pane starts
`bun bin/run.ts`, which runs the binary when it is fresh and runs the source on Bun >= 1.4.4 when it is absent or stale. The source is also the
development path, and `TAB_RECAP_FROM_SOURCE=1` forces it. Compiling adds no runtime package: prefer built-ins (`node:*`, `Intl`,
`util`) over hand-written code, and never add a runtime package. Which of the two runs, the stamp and the fallbacks are in
[`docs/REFERENCE.md`](docs/REFERENCE.md), under "Compiled binary and source".

## Where things are, and where new work goes

```text
src/recap/domain/       PURE. imports only ./ — no I/O, no text, no adapter (fact · ops: the ledger's fold · grouping · gates/, which may also reach one file up)
src/recap/application/  informer · dispatch · decode · watch-set · recap-job · extract-job (operations, gates, one retry) · ops-answer · ledger-input · replay · excerpt
src/recap/render/       pure text for the column; `badge()` ends in `const exhaustive: never`
src/ports/              interfaces only; every fallible read is a sum type (`Unknown`); the state has one port per aggregate: `RecapRecords`, `Ledger` (the facts), `TabViews`, `ColumnVisibility`, `RequestPort`, `CompactionRecords` (the daemon writes, the column and the bar read), `BoundaryLog` (the breaks of a session: the read side; the writes ride the run's transaction), `ClosedLanes` (closure records of closed lanes: `ClosureRecorder`, `ClosureReader`, `ClosureSweep`), `Retention` (forgetting closed tabs, except those a closure record protects); `LaneSettling` is the wait for herdr's status push
src/adapters/           one implementation per port (one summarizer per harness); ONLY herdr/fleet.ts imports the transport (it hands its wire to `herdr/agents.ts`)
src/adapters/db/        the plugin's own SQLite database: one repository per aggregate (recap records, tab views, column visibility, requests, compaction records), the numbered migrations in schema/, the one-time import of the old JSON files in import/
src/i18n/               PURE catalogs: `Messages` (en, es), the recap's sections, `recapLanguageOf`; `es` is typed as `Messages`
src/extensions/         notes shown under a lane (stored-notes)
src/transport/          herdr's socket wire (one connection per RPC, one per subscription)
src/daemon/             composition root + loop (never exits)
src/column/             the column's shared piece: the expanded modal (`expanded-modal.ts`); the relay pane draws the column
src/setup/              composition root of the settings modal (a popup pane); the state is `recap/application/setup-state.ts`, what it writes `setup-changes.ts` (lock keys + config entries: a new row adds its lines there), the keys `setup-keys.ts`, the view `recap/render/setup.ts`
src/compact/             composition root of the compaction popup (a note, then a request); the reducer is `recap/application/compact-keys.ts`, the flow `compaction.ts`, the words `compaction-message.ts` in packages/recap-view (pure; never names the plugin)
src/host/               PLAIN JAVASCRIPT (`.mjs` + `.d.mts`, no TypeScript syntax): the host policy (`policy.mjs`: `MIN_BUN`, `bunAtLeast`, `supportOf`, the refusal's steps and English text), the Host adapter (`bun-host.mjs`), `launch.mjs`, which every launcher calls, and `install.mjs`, the one lookup of the plugin root and of how a process starts another (compiled or from source)
src/*/launch.mjs        the launchers of the column, settings, compaction and daemon (what `bin/run.ts` loads from source, never `main.ts`); `bin/tab-recap.mjs` is the commands'
bin/                    one-shot commands behind the plugin's actions: 0 · 1 · 2 usage · 3 not covered; `bin/run.ts` is what the manifest starts (`bun bin/run.ts <word>`): the compiled binary `dist/tab-recap` when fresh, else the launchers; `bin/compiled.ts` + `bin/dispatch.ts` are the binary's one entry; `bin/build.ts` (`bun bin/build.ts`) compiles it
```

**The domain is a fold**: `(board, observation, instant) → (board, intents)`. Everything the
plugin decides — which tab gets a column, when a column comes back, when a turn ended — is
decided there and tested in `test/fold.test.ts` with no fakes and no timers. Dispatch maps
intents to port calls and decides nothing.

**Adding an intent** is: a member on the `Intent` union → `Dispatch.send` fails to compile
until you handle it → a golden sequence in `test/fold.test.ts`.

**Adding a port** is: the interface in `src/ports/` with a sum-typed result, one adapter, a test.

## Red lines — each is a rule with a bad probe it must bite (ast-grep, or the module graph in `.dependency-cruiser.cjs` checked by `gates/graph.sh`)

| rule | says |
| --- | --- |
| `domain-pure` (dependency-cruiser) | the domain imports only `./` and `src/protocol/` |
| `domain-gates-pure` (dependency-cruiser) | `domain/gates/` imports `./` and `../name.ts` (one file up), nothing else |
| `layers-no-io-core` and `layers-no-io-adapters` (dependency-cruiser) | application and render import no `node:` module (but `node:util`, pure text helpers), adapter, transport or composition root |
| `recap-no-foreign-write` | only adapters write files, only under the plugin's state dir; transcripts and any file an extension reads are read-only |
| `transport-boundary` (dependency-cruiser) | only `adapters/herdr/fleet.ts` imports the transport |
| `drizzle-adapter-only` (dependency-cruiser) | `drizzle-orm` is imported only under `src/adapters/db/` and `test/`; runtime dependencies are pinned exactly |
| `recap-brand-declarations` | a `Brand<...>` type is declared only in the files that declare one today (`rules/recap-brand-declarations.yml`); the brand function and type come from the package root |
| `recap-never-types` | no `pane.send_input`/`agent.send_keys`/`pane.input.set`: a recap never types into a lane; the only prompts are the three entry points of `recap-prompt-boundary` (compaction; handoff from the operator's command; handoff from the enabled handoff exchange), each started only because the operator asked. The third operator path is the desktop need reply (`POST /api/v1/tabs/{tab}/needs/{id}/_/reply/`, desktop tabs only): it pastes the operator's own text through herdr-core |
| `recap-prompt-boundary` | `agent.prompt`, `pane.send_text` and `pane.send_keys` are named in ONE module, `adapters/herdr/agents.ts`; the herdr-core methods `terminal.send` and `terminal.keys` are named in ONE module, `adapters/desktop/constants.ts`. Two operator paths reach `agents.ts`, and only because the operator asked: the compaction (`recap/application/compaction.ts`, from the compaction request queue: one prompt for codex and opencode, a typed line for claude) and the handoff (`recap/application/handoff-flow.ts`, from the handoff request queue: one prompt). The third operator path is the desktop need reply (`POST /api/v1/tabs/{tab}/needs/{id}/_/reply/`, desktop tabs only; a tab of the terminal host gets `409008 unsupported`): it pastes the operator's text through `terminal.send` only (the agent port's `prompt` is `pasted` on herdr-core), and the desktop compaction types a line through `terminal.keys` and `terminal.send`. Two adapters type: `adapters/herdr/agents.ts` and `adapters/herdr-core/agents.ts`; the rule still names `adapters/desktop/constants.ts` for the herdr-core methods. This is a documented convention for who may reach the agent port: the rule matches the herdr method names in that one adapter and does not see the callers |
| `recap-sqlite-readonly` | a SQLite database (`bun:sqlite` `Database`) is opened `{ readonly: true }`: opencode's store is the agent's, never ours — only `src/adapters/db/` opens one writable (its own) |
| `recap-write-transactions` | no bare `BEGIN`: a transaction is `writeTransaction` (`BEGIN IMMEDIATE`, rollback on a throw), in `packages/session-ledger-sqlite/src/connection.ts` only |
| `recap-no-raw-prepare` | no raw `prepare` in `adapters/db/` outside the allowlist (sqlite_schema and PRAGMA probes, `VACUUM INTO`, migrations, foreign read-only DBs, the import path); queries are Drizzle builders or typed `sql` templates over `adapters/db/drizzle/` |
| `recap-no-drizzle-transaction` | no Drizzle `.transaction(...)`: `writeTransaction` is the only transaction primitive |
| `recap-host-probes-at-the-edge` | `process.platform`, `os.platform()`/`os.type()`, `process.env.PATH` only in `src/host/` and the `*-posix`/`*-xdg` adapters: the rest asks the Host, ProcessControl or ConfigPaths port |
| `recap-vocabulary` | no `summary`, `sidebar`, `panel`, `offset`, `worker` in identifiers |
| `recap-no-comments` | the code carries no comments: meaning lives in names, types, small functions and tests, rationale in CONTEXT.md, the README or the OpenSpec design. Directive pragmas (`@ts-expect-error`, `oxlint-disable…`, `ast-grep-ignore`) stay; released migrations keep the code they run (only their types may change), held by `ci/check-migrations.sh`, and listed under the rule's `ignores` |

**A fifth red line is enforced at run time, not by a rule: a recap never closes, resizes or moves a pane that hosts
an agent.** It is checked three times — `adapters/herdr/column-panes.ts` (a column is only a pane titled EXACTLY
`tab-recap`/`tab-recap:bar` that hosts no agent and, when herdr reports a label, is labelled `Recap`), the domain
(`fold.ts` never adopts an agent pane as a column and never lets a `close-column` name a lane), and the `HerdrFleet`
edge (`close`/`resize` look the pane up in a fresh snapshot first and refuse with an `Unknown`). There is no
exception: `HerdrFleet` has no `swap` and no `focus` at all, and a phone bar is docked with a split below the
tab's lowest pane — herdr splits only right or down, so the bar sits at the bottom, never on top.

## Three facts about herdr that shaped the code (measured on 0.9.0)

- **One `events.subscribe` per connection.** A second one resets the socket, so a changed watch
  set means a new subscription (subscribe first, snapshot second — a subscription delivers
  changes, never the present).
- **Emitted event names use underscores** (`pane_agent_status_changed`) while subscription
  types use dots; `decode()` accepts both.
- **A split pane has no width at creation.** `pane.resize` moves the divider in ratio units
  (0.5 → 0.6 with `--amount 0.1`), clamped at 0.9 — `domain/layout.ts` computes the one move.
  The pty is a few cells narrower than the layout rect: always ask the tty for its size.

## Gates

```bash
bun install            # tsgo, oxlint (dev) and the runtime dependencies @stateforge-labs/herdr-sdk, @stateforge-labs/harness-adapters, @stateforge-labs/harness-hooks, drizzle-orm and isomorphic-git (pinned exactly), plus the workspace packages session-ledger, session-ledger-sqlite and recap-view (workspace:*)
bash gates/run.sh lint        # rules + their probes, vocabulary ↔ CONTEXT.md, oxlint (type-aware: it is also the type check of the tree), and seeds it must reject
bash gates/run.sh test        # bun test
```

On a shared machine, set `TEST_HOST_LOCK=<file>` so lint and test queue across every checkout (`TEST_HOST_SLOTS=<n>` lets n run at
once), and `TEST_CONCURRENCY=<n>` to cap the test runner's parallel files (`ci/host-limits.sh`). Unset, they do nothing.
