# Tab Recap reference

The full reference for Tab Recap: how the recap is kept, the expanded view, compaction, handoff, autocompact, the models,
the desktop app, the other tools and the state. The [README](../README.md) has the install and the commands; the
[user guide](../GUIDE.md) has the everyday use and the troubleshooting.

## Contents

- [What the recap is](#what-the-recap-is)
- [The expanded view](#the-expanded-view)
- [Chapters and retention](#chapters-and-retention)
- [How the recap is kept](#how-the-recap-is-kept)
- [Hooks](#hooks)
- [Agent recap tools](#agent-recap-tools)
- [Self-roll](#self-roll)
- [Compaction](#compaction)
- [Handoff](#handoff)
- [Autocompact](#autocompact)
- [Models](#models)
- [How recaps are checked](#how-recaps-are-checked)
- [Your own command](#your-own-command)
- [Desktop app (herdr-app)](#desktop-app-herdr-app)
- [Platform notes](#platform-notes)
- [For other tools](#for-other-tools)
- [Configuration reference](#configuration-reference)
- [Recap runs](#recap-runs)
- [State and rolling back](#state-and-rolling-back)
- [Operator eval scripts](#operator-eval-scripts)
- [Develop](#develop)

## What the recap is

The recap is a **ledger of facts**, each one line (16 words at most) in one of eight sections, always in the
same order in the column: Goal, Now, Needs you, Done, Decisions, Next, Links and Rules. An empty section
shows `—`. A fact keeps its identity: when it first appeared and was last confirmed, which turn it came
from, and — for a decision — its **reason**. At the end of a turn the writer is shown the facts that are
open (and the ones closed in the last two hours) and answers **operations**: `add` what is new, `update`
what changed, `close` what finished (`done`), was wrong (`wrong`), was replaced (`superseded`) or was
answered (`answered`). Nothing is regenerated, so nothing is rephrased turn after turn, and a closed fact
stays in the story with its reason.

- **The column and the bar** draw the open facts: the newest of each section, capped (the goal is one line;
  now 3, needs 3, done 5, decisions 3, next 5, links 6, rules 5). The caps are a rule of the *view*, enforced
  in code; the store keeps every fact.
- **The expanded view** (Enter or a tap) draws all of it — see below.
- **Where the view draws from.** The column, the bar and the modal are drawn by the relay pane (`src/pane/launch.mjs`)
  from the daemon's view server, which `TAB_RECAP_VIEW_SERVER` turns on (`on` by default). The pane reads no store.
  `off` stops the daemon's view server and the Recap panes show that the daemon is not reachable; there is no in-process column any more.
- **From 1.x:** migration 6 imports the lines your old recaps carried as facts (equal lines of a task across
  runs become one fact; the last good run's are open, the rest closed as `rewritten`); every task's column
  reads the same after the upgrade as before. The old `item` table is kept read-only.

## The expanded view

`tab-recap.show`, Enter in the column or a tap on the bar or the column opens the whole session from the
ledger, at once and with no model call. In order: the curator's *session so far* paragraph (when there is one),
**Goal**, **Now**, **Needs you** (oldest first, each with how long it has waited), **Timeline** (done facts
and every closed fact, newest first, with the time and, for a closed fact, why it closed; a date line when the
day changes), **Decisions** (the text, then its reason), **Next**, **Rules**, **Links** and **Session facts**:

```text
started 09:12 · 6 h 12 min          turns 41 (turn 36 · focus 3 · asked 2)
compactions 2 (800k → 14k · 39k → 3k) · chapters 3
claude · orchestrator  34 % of 1M   codex · host  12 % of 272k
repo herdr-plugins · branch main
files src/cart.ts (7), src/checkout.ts (5), …
```

The session facts are computed from the store and the agents' own records, never written by a model; a
fact that is not known is left out. From 140 cells wide the view has two columns (story left, reference
right); narrower, one column in that order. Scrolling and keys are the modal's: `j`/`k`, Space/`b`, `g`/`G`,
`r`, `c`, `s`, `q`/Esc.

**Breaks.** Where an agent compacted, the timeline draws a gray line across the column with the tokens
before and after and how long it took when the agent's records say so (`── compacted 800k → 14k · 16 s ──`;
`── compacted ──` when they do not, never a guess); where a new conversation began in the same pane it
draws `── new session ──`. See [Chapters](#chapters-and-retention).

**Session facts** are computed, never written by a model; the files edited most are counted from the agents' own
records, read-only (the most recent 4 MB of each).

![The expanded view](screens/expanded-en.png)

**The curator** is a job like the others (see [Models](#models)) that runs when the view opens and the facts changed
since it last ran, at most once per five minutes per task. It may close facts as *merged* into another and writes the
"session so far" paragraph shown at the top (at most 120 words); anything else it answers is refused and logged. The
view shows the last paragraph with its time and `updating…` while the curator runs, and never waits for it.

## Chapters and retention

A session breaks when an agent compacts its context or a new conversation starts in the same pane. After
each read of an agent's transcript the plugin records every compaction the agent's own records show that
is newer than the lane's last break — Claude's `compact_boundary`, Codex's `compacted` row, opencode's
compaction answer — as a **boundary** with the record's own time and tokens, and a new transcript in a pane that
had one as a `switched` boundary naming the transcript it replaces. A compaction is **manual** when the
plugin started one for that lane in the ten minutes before the record, else **auto**; a compaction the
plugin drove points at its boundary (`compaction.boundary_id`). A boundary seals the tab's current **chapter**
and opens the next in the same transaction; the run that follows belongs to it. A compaction the plugin did
not drive is only known at the next read, but its boundary carries the record's own time, so the timeline is
right even when it was recorded late. opencode's marks are tested on recorded fixtures only.

**Retention.** `TAB_RECAP_KEEP_DAYS` (default 30; `0` keeps everything): the daemon's daily retention pass removes a tab last
seen longer ago than that and with no column open, with its facts, runs, saved inputs, verdicts, chapters,
boundaries and compaction records — one transaction per tab, logged with the counts. A tab seen within the
period is never touched, whatever its size.

**Closed lanes.** When a lane leaves the board (its pane closed, its agent left the pane, or its agent kind changed
in the pane), the plugin records a **closure record** for it: the pane, the agent, the working directory, the close
instant and the task that lane produced in that stretch. `TAB_RECAP_CLOSED_LANE_DAYS` (default 14; `0` records
nothing and keeps no record) is how long those records stay. Within that window a closed lane's work can be handed
over with `tab-recap handoff --from-closed <pane> --tab <tab-id> --closed-at <epoch-ms>`; `--list-closed --tab <tab-id>`
lists the retained closures, newest first. A tab holding a closure record inside the window is not removed by
`TAB_RECAP_KEEP_DAYS`. Known limits: a run that finishes after the close is not attributed to the closed lane; a
`/clear` is not a closure (the live path still reaches its ledger); a crash that leaves a live shell in the pane is
not a closure while herdr still reports the pane as a lane.

## How the recap is kept

Since 2.0 a recap is not rewritten on every turn: it is a **ledger of facts** per task. A fact has an id, a
section (goal, now, needs, done, decisions, next, links, rules), a text of at most 16 words, a why (always for a
decision), an optional reference and agent, when it was first and last seen, and a state: *open*, or *closed* with
the reason — `done`, `wrong`, `superseded`, `answered` (the writer), `merged` or `rewritten` (the curator and the import).
Facts are never deleted.

**Writer's view.** `TAB_RECAP_WRITER_PRUNE=off` by default. When set to `on`, the writer sees every open `goal`, `now`,
`needs`, `decisions` and `rules` fact; the newest `TAB_RECAP_WRITER_KEEP_NEWEST` `done` and `links` facts per task
(default 10, range 1–50); and `next` facts seen within `TAB_RECAP_WRITER_NEXT_HOURS` (default 24, range 1–720), up
to the same newest-fact limit. A hidden count tells the writer how many open facts in each section it cannot see or
change. The curator continues to receive the full open ledger. It is off by default.

The writer is shown the task's open facts (and those closed in the last two hours) as `<ledger>` in the version 2
document, with ids `f1…fn`, plus only what is new in each transcript, and answers **operations** only:

```json
{"ops": [
  {"op": "add", "section": "done", "text": "Opened !34 for feat/cart", "why": null, "ref": "!34", "at": "16:41", "agent": "a1"},
  {"op": "update", "id": "f12", "text": "Merge !34 after the pipeline", "why": null},
  {"op": "close", "id": "f3", "why": "done"}
]}
```

Closes are applied first, then updates, then adds, in one transaction with the run. An operation naming an unknown id,
changing a closed fact, closing without a reason, adding a second goal, or adding what the ledger already says is
**refused**, sent back to the writer once with the reason, and dropped if it is still refused. `goal` is one open fact
per task: adding one closes the previous as `superseded`.

**Anchors.** Every `add` carries an `"anchor"`: at most 120 characters copied word for word from the turn, tool call or agent
note the fact comes from. A gate checks that the quote is in the input (whitespace and punctuation are folded, case is kept), so
"supported" is checked by code before the judge looks at it; the quote is stored with the fact and shown to the writer in the
ledger. An `update` may carry an anchor too; a `close` never does. A fact imported from 1.x has none.

The column, the bar and the modal draw, per task and section, the **newest open facts** under the same caps as always
(now 3, needs 3, done 5, decisions 3, next 5, links 6, rules 5, one goal). The caps only decide what is *shown*: the
database keeps every fact, and the compaction brief is written from all of them, closed ones with their reasons.

**Upgrading from 1.x:** the first start of 2.0 copies the database to `tab-recap.db.v5.bak`, then turns the stored
recaps into facts — equal lines of a task across runs become one fact with its first and last time, the last good run's
lines are open, the rest are closed as `rewritten`, a decision that never said why carries "(not recorded)". Every
column shows exactly what it showed before. The old `item` rows are kept, no longer written.

**Breaking, for a custom writer:** `TAB_RECAP_CUSTOM_CMD` now receives the version 2 document and must print the
`{"ops": [...]}` object above (one task: no `task` field; several: an `add` may carry `"task": "t2"`). A command that still
prints the old recap JSON makes the run fail with `custom writer must answer operations (see README)` in the log, and
nothing is stored: the old shape has no ids to operate on.

**Measure it:** `bun bin/tab-recap.ts eval --replay <transcript.jsonl> [--kind claude|codex] [--tab <label>]
[--compare-imported <tab>] [--pipeline one|enumerate|enumerate+gates|full]` reads a stored transcript from the start, runs the writer once per turn against a
scratch database in a temporary directory (the real one is never written), judges the facts it leaves with the judge job (the same
report as `eval --sample`, below), and prints the ledger it ends with. `--compare-imported` reads the tab's 1.x recaps from the
real database (read-only) and judges, **per chapter**, the last good 1.x recap of the chapter as one state against the replay's
ledger state at the same time — the same key facts, the same read-back questions, the same evidence (the chapter's turns, without
the ledgers the replay's own writer was shown) — and prints them side by side per chapter and summed. The report names the
pipeline, the writer job and the judge job, so two reports can be compared. With the judge job off it prints the checks that
need no model.

**How a turn is read.** The new turns of a run are not summarised in one call. They go through a *pipeline*
(`TAB_RECAP_PIPELINE`, default `one`):

1. **Enumerate.** A long turn is cut into chunks of at most 6 000 characters (between turns; inside a turn, between bursts of
   tool calls) and each chunk is read by one call at *low* effort that goes through every section and lists the facts it
   holds, each with a quote copied from the chunk (the *anchor*) — or none. Events a session is made of are never left to the
   model's attention: a `git commit`/`merge`/`push`/`tag`, `gh pr`/`release`, `glab mr`, an edit, an error (`Error`, `FAIL`, `✖`,
   `Traceback`) and a question found by plain code become *triggers* the call must either turn into a candidate or skip with a
   reason; a trigger it ignores still reaches the writer, flagged.
2. **Ask back** (`full` only). When the turn was long (more than one chunk) or the candidates are few (fewer than one per 2 000
   characters), the six read-back questions no candidate answers, and what changed about the open facts the turn mentions,
   drive one more enumeration restricted to those questions. Never a third.
3. **Reconcile.** The writer — the recap writer job, at its own effort — is given the candidates, the open facts and the
   newest turns for context, and answers the usual operations; a new fact is added only from a candidate, copying its anchor.
   The gates and the one correction retry work as before.

`TAB_RECAP_PIPELINE` takes `one` (the single call of 2.0 with the 2.1 gates, the default), `enumerate`, `enumerate+gates` or `full`; on
the 40-prompt replay of `experiments/EXP-001` the piped ones did not raise coverage or the read-back beyond `one` and cost 2.4–2.8× the
model calls, so they are off unless set; `tab-recap eval --replay
<file> --pipeline <name>` runs the same transcript through any of them, and its report names the pipeline, the writer, the
enumeration and the cost per turn, so two reports can be compared. A writer that is a custom command (`TAB_RECAP_CUSTOM_CMD`)
always takes the single call. When the enumeration fails the run takes the single call, so a turn is never lost.

**The ledger is reconciled.** Every `TAB_RECAP_RECONCILE_EVERY` turns (default 8), on the first run after a compaction and when
the expanded view opens after new turns, the curator job (see [Models](#models)) reads the open facts beside the newest turns
and may update a fact, close it (`done`, `wrong`, `superseded`, or `answered` — only for a *needs* fact) or merge it into another;
it never adds. Each update and close carries a quote of the turns that shows the change; one without a quote in the turns is
refused, so a fact is never closed because a summary the agent wrote after a compaction leaves it out. At most one such call per
task every five minutes.

### One session in two tabs

The same agent session can be shown by two tabs of the one store, for example the herdr TUI and herdr-app both following one Claude Code
session. With `TAB_RECAP_SESSION_SCOPES=off`, each tab keeps its own ledger and its writer prompt is the same bytes as before; two things are shared.

**The cursor floor.** A tab reads a session's transcript file from its stored cursor. When another tab of the store has stored a
higher cursor on the same file, the tab starts from that one, so a turn is extracted once, by whichever tab runs first, and not once
per tab. Only other tabs lift the floor: a tab's own other panes never do. While one tab reads a chunk, an in-memory reservation
(kept by the daemon for at most 10 minutes, and dropped once the cursor has moved past the chunk) makes a second tab that asks at the
same moment find nothing new, so two tabs never both take the same turn. `TAB_RECAP_SESSION_SHARE=off` turns the floor and the
reservation off.

**Shared history.** Under a tab's own tasks, the column, the expanded view and herdr-app show, read-only, the open tasks other tabs hold
for the same agent session, each named after its origin (`from herdr TUI`, `from herdr-app`, or the tab id when no host owns the
tab). They are read from the store when the view is drawn, never reach a writer prompt or a stored row, and are capped: at most 3
origin tabs, 2 tasks of each and a few open facts per section (goal 1; needs, now, decisions and rules 3; next 5; done and links
none), with `and N more in the other view` for the rest. An answer is reused for 5 seconds. `TAB_RECAP_SESSION_SHARE=off` hides them.

**Session scopes.** With `TAB_RECAP_SESSION_SCOPES=on` (the default, needing `TAB_RECAP_SESSION_SHARE=on`) the recap of an agent session is
one scope, `ss:<agent>:<session id>`, written by one writer per turn whichever tab shows it, so the herdr TUI and herdr-app show the same
open set and a tab that starts showing a followed session shows it at once. The first time a session's scope opens it adopts the union of
the open facts of every tab that showed the session, each part of the conversation counted once; facts a closed tab had put away stay
put away. When a pane moves to a new session, the tab's open items are copied into the new scope (insert-only); a tab that still shows
the old session keeps its copies, and the two are closed separately. A large tab's items travel in every view, so one measured
session's call grew from about 186 KB to about 298 KB. `TAB_RECAP_SESSION_SCOPES=off` after a restart gives back one recap per tab;
the scope rows stay and return when it is on again.

## Hooks

With `TAB_RECAP_HOOKS=on` (the default), Claude Code and Codex call the daemon over a local socket in the state folder
at three points: `Stop` (the end of a turn), `SessionStart` and `PreCompact`; Claude Code also calls it at `UserPromptSubmit` (see
[The change feed](#the-change-feed)). A turn's end is a recap run for that tab,
so the writer runs once per turn and is not woken by polling. Each harness gets the same entries, written by
`tab-recap hooks install [--harness claude|codex]` into `~/.claude/settings.json` (Claude Code) and `~/.codex/hooks.json`
(Codex); `tab-recap hooks uninstall` removes them. An install that finds the entries already there changes nothing.

- **Following.** The daemon answers only for a session it follows, the lanes of the tabs on its board. Any other session,
  and tab-recap's own headless jobs, get `{}` and cause no engine call.
- **Fail open.** When the daemon is down or the socket does not answer, the hook prints `{}` and exits 0, so the agent
  is never held up.
- **Codex trust.** Codex runs a new hook only after you trust it on its `/hooks` screen.
- **Restart.** The key is read once at daemon start: restart the daemon after changing it.
- **Claude's PreCompact.** Claude's `PreCompact` entry runs its own script, `hook-claude-pre-compact.sh` in the state
  folder, which posts to the socket and prints the daemon's answer. It prints nothing unless the daemon holds an automatic
  compaction (see Idle hold under Autocompact); the library's `{}` would otherwise be read as summary instructions.
  `hooks install` replaces an older `PreCompact` entry that pointed at the shared shim, and `hooks uninstall` removes both.
- **Off.** `TAB_RECAP_HOOKS=off` starts no listener, and `tab-recap hooks` exits 3 (not available).

Exit codes of the command: 0 when it wrote or found the entries, 1 when it refused (with the reason), 2 for a usage
error, 3 when the hooks switch is off.

## Agent recap tools

With `TAB_RECAP_AGENT_TOOLS=on` (`off` by default), a Claude Code agent that runs in a lane can read its own session's
ledger and propose changes to it through five MCP tools. The agent only proposes: it never writes the ledger.

- **Install.** Set the key to `on`, restart the daemon, then run `tab-recap mcp install`. It writes `agent-mcp.mjs` (mode 0600)
  into the state folder and registers it with `claude mcp add -s user tab-recap -- bun <state folder>/agent-mcp.mjs`. An
  install that finds both in place changes nothing. If `claude mcp get tab-recap` shows another command or path than the one
  install would write, install removes the registration and adds it again. `tab-recap mcp uninstall` runs
  `claude mcp remove -s user tab-recap` and deletes the file. Uninstall works when the key is `off`; only install needs it `on`. Start a new Claude Code session afterwards: Claude Code loads its MCP servers at session start.
- **The relay.** `agent-mcp.mjs` is a small script that Claude Code starts with `bun` as an MCP server over
  stdio; it uses only Bun's own APIs and no package. It answers `initialize`, `server/discover` and `ping` itself and
  forwards `tools/list`, `tools/call` and every other method to the daemon on `api.sock`,
  route `/api/v1/agent/mcp/`. When the daemon is down or the key is off, a tool call returns an error text and the agent
  carries on. It sends the pane (`HERDR_PANE_ID`) and session (`CLAUDE_CODE_SESSION_ID`) it was started with; the model
  controls only the tool arguments. The daemon finds the lane from the session id, as the hooks do, and so it works in herdr
  and in herdr-app alike: the Claude Code lane whose current session is the sent id. When no lane has that session, the
  daemon takes the one Claude Code lane whose pane held the sent id just before its current session, and the board has not
  reported it again since the current session first appeared (after `/clear`, for example). The pane id never picks the
  lane when a session id is sent. An older id, an id that two lanes could claim, or an id of a pane whose board goes back and
  forth between two sessions (a nested agent), is refused: `session-mismatch` when the sent pane is a Claude Code lane,
  `not-a-lane` when it is not. When the relay sends no session id, the daemon uses the sent pane id.
- **Relay refresh.** At start, with `TAB_RECAP_AGENT_TOOLS=on`, the daemon renders the relay again. When `agent-mcp.mjs` exists with
  other bytes, the daemon writes the new bytes atomically at mode 0600. It leaves a current file as it is and creates no file. A
  failure to write goes to `daemon.log` and does not stop the daemon. The change reaches a Claude Code session that starts after
  that. `tab-recap mcp install` still registers the relay, and it is not needed after an upgrade.
- **Skills.** The relay serves four Agent Skills through the MCP Skills extension (`io.modelcontextprotocol/skills`, protocol revision
  2026-07-28 and later): `working-memory`, `checkpoint`, `catch-up` and `troubleshoot`. The files are `skills/<name>/SKILL.md` in the
  plugin. They are embedded in the compiled binary and read from the source tree in the source run. The daemon fills each
  placeholder with the limits and the setting names of the installed version. The digest (`sha256:` and 64 hex characters) covers the served bytes.
  Claude Code lists a served skill as `/tab-recap:<name>`.
  - The relay answers `initialize`, `server/discover` and `ping` itself. Both `initialize` and `server/discover` declare `tools`,
    `resources` and the extension. It accepts `params._meta` and ignores it. It sends every other method to the daemon as the request
    kind `rpc`. The daemon answers `skills/list`, `skills/get`, `resources/read`, `resources/list` and `resources/templates/list`.
    Other methods get -32601. An unknown uri gets -32602. With the daemon down, the relay answers -32603 with the "not reachable" text.
  - While `TAB_RECAP_AGENT_TOOLS` is `on`, every caller gets the skills, with no caller resolution: the text is general how-to and
    holds no data of a session. Claude Code reads `skills/list` once at connect time, before herdr follows a new lane. Every result has
    `ttlMs` 300 000 and `cacheScope` `public`. `resources/list` answers the skill files and is never an error. Claude Code 2.1.337
    sends `server/discover`, then `skills/list`, `resources/list` and `tools/list`, all with `params._meta` and with no `initialize`.
  - Skills from MCP servers are a public beta. Claude Code 2.1.331 or newer reads them, not in `claude -p`. Claude Code reads at most
    100 skills for each server, 100 KB for each text file and 400 KB for each skill. Each skill here has a few KB.
- **Run the command.** An installed plugin puts no `tab-recap` word on your `PATH`. Run `bun bin/tab-recap.ts mcp install` in the
  plugin folder instead. On Linux the folder of a plugin from `herdr plugin install` is
  `~/.config/herdr/plugins/github-installations/tab-recap-<id>/<n>/checkout/tab-recap`. For a linked checkout it is the
  `tab-recap/` folder of that checkout. The commands in this document that start with `tab-recap` run the same way.
- **Load and check.** Claude Code reads its MCP servers when a session starts, so start a new session. A running session does not get
  the tools from `/reload-plugins` or `/reload-skills`, because tab-recap is a user-scope server: restart it. `claude mcp list` then shows
  `tab-recap: bun <state folder>/agent-mcp.mjs - ✔ Connected`. In a lane, ask the agent to call `recap_open`: the answer starts
  with `Open notes of this conversation.`, or says "tab-recap has no open notes for this conversation yet." when the session has
  no notes. A refusal text tells why the caller was not found (`not-a-lane`, `session-mismatch` and the others below).
- **herdr-app.** The tools work the same in herdr-app and in the herdr terminal UI. The daemon finds the lane from the
  session id and not from the pane. herdr-app needs nothing more for them. The mod starts the one daemon with
  `tab-recap-desktop ensure` (see [Desktop app (herdr-app)](#desktop-app-herdr-app)), and the relay talks to that daemon.
- **Reading.** `recap_open` and `recap_search` read the open facts and the facts closed in the last two hours of the caller's
  own session; an answer is at most 9 000 bytes. A fact closed earlier answers like an unknown id. The proposal review reads the
  same window. No tool takes a session, tab or task: the daemon finds the caller from the session (else the pane) the
  relay sends. A fact has a short id: `#` and at least six hex characters of a hash of the fact's id, longer when two facts of
  the session would share them. A prefix that two facts share names none of them, and a short id of another session answers
  like an unknown one. The text a compaction restores carries the short ids when the key is `on`, with one closing line that
  names the tools; with the key `off` it has neither.
- **Proposing.** `recap_propose_close` proposes closing a fact (`done`, `answered`, `wrong` or `superseded`) and
  `recap_propose_add` proposes a new one (a section, a text and, for a decision, a why). Every proposal carries an argument of
  at most 1 200 characters. The goal and the rules of a task are never changed by a proposal. A proposal has a short id of the
  form `#p` and at least six hex characters, built like a fact's, and `reply_to` names the proposal of the round before.
- **The proposal review.** One model job (the review settings in [Models](#models) default to the curator's) judges each
  proposal against the task's open and recently closed facts, the proposal with its earlier rounds, and the last turns
  (12 000 characters) of the conversation the proposal came from, also when the pane has switched session since. When that
  transcript cannot be read, the review gets no turns and its input says so (`unreachable="yes"`). It answers a verdict and a reason of at most 24 words: `accepted`, `rejected` or `asked`. The plugin
  applies an accepted proposal through the ledger's gates: a close as an operator's answer would close it, an add as a fact of
  the tab's latest run, then it redraws the column. The gates run on the facts as they are after the verdict, so a fact that the
  recap writer added during the review refuses a duplicate add. The ledger write and the decision are one transaction. A refusal
  by a gate is a `rejected` verdict with the gate's reason. The
  review runs one proposal at a time for each scope. A model that cannot be reached, or an answer that fails its check twice, leaves
  the proposal without a verdict and tells the agent to propose again.
- **Limits.** At most five proposals are pending per session, at most 20 proposals are reviewed per session in any rolling hour
  (the next one is refused `too-many-reviews`), and at most three rounds per chain: after a `rejected` or `asked` verdict the
  agent may reply with `reply_to`. The round of a reply is one more than the highest round of its chain, so a fourth proposal of
  a chain is refused `rounds`, also when it replies to an older round. With `TAB_RECAP_REVIEW_BY=off` the agent gets a final
  answer that the proposal review is off on this machine. A proposal needs the session
  id: without one the caller can read but not propose. A call waits up to 45 seconds for the verdict and then answers
  `pending`; `recap_proposals` lists the proposals of the session, newest first, with their verdicts, so a later verdict is found there. A
  restart of the daemon drops the proposals that were still pending.
- **Deny rules.** The agent's own Bash and Read tools can still read the state folder, including the store. To keep it to
  the tools, deny them in `~/.claude/settings.json` (replace the path with your state folder):

  ```json
  {
    "permissions": {
      "deny": [
        "Read(~/.local/state/herdr/plugins/tab-recap/**)",
        "Bash(* ~/.local/state/herdr/plugins/tab-recap/*)"
      ]
    }
  }
  ```

  The MCP server is a child process of Claude Code, not a tool call, so these rules do not stop it. A Bash rule matches
  command text only; it does not catch every way to reach a file.
- **Off.** `TAB_RECAP_AGENT_TOOLS=off` serves no tools, and `tab-recap mcp install` exits 3 (not available); `tab-recap mcp uninstall` still works. The key is read once
  at daemon start: restart the daemon after changing it.

Exit codes of the command: 0 when it wrote, removed or found nothing to change, 1 when it refused (the `claude` command
failed, or the file could not be written), 2 for a usage error, 3 when the key is off.

## The change feed

With the hook listener on and `TAB_RECAP_HOOKS_FEED` `on` (unset, it is `on` exactly when `TAB_RECAP_AGENT_TOOLS` is `on`), the
daemon answers Claude Code's `UserPromptSubmit` for a followed lane with what changed in the session's ledger since the
session's last answered prompt, as context the agent sees with its prompt, and with nothing at all when nothing changed.
`tab-recap hooks install` writes the entry (an install that finds it changes nothing); the key is read at each hook.

- **What it tells.** The verdicts (with reasons) of the session's proposals decided since then; the facts of the session's tasks
  closed since then by the writer (`done`, `wrong`, `superseded`) or by you (`answered`, from the column); and the open facts
  the writer added or reworded since then, except the goal and the Now notes. Each fact carries its short id: `#` and the
  shortest prefix, at least 6 hex characters, of a hash of its id that no other fact of the session shares. The fact a proposal applied is
  named by its verdict only. Each change is told once.
- **How much.** At most 1 500 bytes; what does not fit is replaced by a last line counting it.
- **The first prompt after `/clear` or a resume.** `SessionStart` with source `startup`, `clear` or `resume` answers nothing (herdr
  may not have reported the new session yet) and marks the session. Its first prompt gets the restore instead of the feed, once: the
  session's own facts, or, for a new session, those of the session the pane held before, fitted to 9 000 bytes like the
  compaction restore, and nothing when there are none. `TAB_RECAP_HOOKS_RESTORE=off` leaves it out. A `compact` source never marks.
- **State.** One row per session in `feed_cursor` (the instant of its last answered prompt and whether its restore is pending),
  forgotten 30 days after its last use. A session the daemon does not follow gets nothing from the prompt hook.

## Self-roll

With `TAB_RECAP_SELF_ROLL=on` (the default), the daemon notices a plugin upgrade. It restarts itself on the new code. It
asks the herdr server for the active install of the plugin. If no herdr server answers (for example, when only herdr-app
runs), it reads `plugins.json`. This file is in the folder of the herdr configuration file (`HERDR_CONFIG_PATH`, default
`~/.config/herdr`). The daemon uses the enabled entry of the plugin. If neither gives an install, it reads the version in its
own `herdr-plugin.toml`.

The version must differ from the one the daemon started on. It must also stay the same for two checks in a row. Then the
daemon starts a successor from the root of the active install and stops. The successor starts after the old daemon exits,
so a restart happens once per upgrade, not in a loop. The process that starts the successor runs
in the folder of the new version, because the upgrade can delete the folder of the old one.

- **Idle first.** A restart waits while an autocompact is running, and the next check after it ends rolls the daemon.
- **No restart without an upgrade.** Nothing rolls while the installed version equals the running one.
- **Off.** `TAB_RECAP_SELF_ROLL=off` keeps the daemon on the version it started on until you restart it yourself. The key
  is read once at daemon start.

## Compaction

`tab-recap.compact` (bind it, e.g. `prefix+shift+c`; or `c` in the column or the modal):

1. A popup asks for an optional note (up to 280 characters). Enter on an empty note sends without it; Esc cancels.
   Two ways skip the popup: `TAB_RECAP_COMPACT_NOTE=skip` (the setting; `ask` by default) queues the compaction at once
   with no note, and `tab-recap compact --note "<text>"` queues it at once with that note, whatever the setting says.
   `--note ""` queues with no note. A note is one line, at most 280 characters, as the popup keeps it; control characters
   are dropped (a tab or a newline becomes a space). A note that starts with `-` takes the `=` form: `--note=-x`.
2. The recap is refreshed. Then each target agent (`TAB_RECAP_COMPACT_TARGET`: `focused` by default,
   `all`, or kinds like `claude,codex`) that is **idle or done** gets a message written as your own
   instruction, in English, never naming the plugin, at most 3 000 characters. A **brief** writer (a
   model call, see [Models](#models)) reads the **whole session** — every fact of the agent's tasks, open and
   closed, with its reason, why it closed and its times, your note, the latest recap and the agent's last turns — and writes what the agent's own
   summary must keep, recall first: your note, the goal, decisions **with their reasons**, questions waiting for
   you, unfinished work with errors and failing tests, the standing rules you gave, and exact references; and
   to drop tool output, finished-step detail and resolved dead ends. Facts closed before the agent's last
   compaction are marked `settled="yes"` in the brief's input and named in one line as settled, so the agent's
   summary does not re-open them. A notification says it is being written.
   If the brief cannot be written (the job is `off`, no such CLI, a timeout, an answer that names the plugin),
   a template filled from the latest recap is used instead (references are trimmed first when it is too long;
   the note and the goal never), so compaction always happens. A word like `tab`, `recap` or `plugin` is
   refused in a brief only when the agent's own conversation never uses it (a session about a browser tab
   may say "tab"); the names `tab-recap` and `recap column` stay refused unless the conversation says them.
   The template obeys the same rule: a recap item that names the plugin is left out of it.
3. **claude** gets `/compact ` typed, then the guidance typed, then Enter — in pieces, so it runs as a command
   at any length (a pasted block, or one long send, would be taken as a message and never compact).
   **codex** and **opencode** run their own `/compact`, then get one short message with the same points that
   asks only for "ok".

After the command is sent, herdr's own push says when the agent is free again (idle or done); the flow
reacts to it at once (it polls only while the daemon is not hearing from herdr) and reads the agent's records
(read-only): Claude's `compact_boundary` row means it compacted, and carries the tokens before and after and
how long it took; an `Error during compaction` row (its own summarizer failed) means the same guidance is
typed once more; Codex's `compacted` row means it compacted (the context before and after come from the
`token_count` rows around it), and only then does it get the restore message. If the records say nothing yet
they are read again a moment later. The records are the ones of the session herdr reports for the agent's pane now,
so a new agent, or one resumed into a new session, is confirmed in its own session.

**One restore per compaction.** When the hook listener is on and `TAB_RECAP_HOOKS_RESTORE` is `on` (the default), a
Codex compaction that tab-recap types hands its restore message to the SessionStart hook (`source` `compact`) before it
types `/compact`. Whichever comes first takes the message: the hook returns it to the agent as context, or, once the
compaction is confirmed, the typed restore sends it. The other then sends nothing, so the agent gets the same text once,
whatever order the hook and the confirmation arrive in. A Claude compaction, which has no typed restore, and a compaction tab-recap did not type (yours, or the agent's own)
get the session's open facts from the hook instead. With `TAB_RECAP_HOOKS_RESTORE=off` the hook returns nothing and the
typed restore is always sent.

**The restore fits what the agent shows whole.** The open facts the hook returns are fitted to 9 000 bytes, below the 10 000
characters Claude Code keeps whole (a longer context reaches the model only as a short preview). When they do not fit, the
oldest Now and Next notes go first, then the oldest Done, Links and closed notes, then the oldest needs, decisions and rules;
the goal always stays, and a last line counts what was left out. A handoff keeps its own 16 KiB budget and never drops a need.

**One compaction per lane.** A lane has one compaction at a time, whatever asked for it (you, autocompact, or
another tool's `compact-req-<tool>` token). A request for a lane that is already queued or compacting joins that
compaction and starts no second one. The operator's toast says so (`already compacting: this request joins that
compaction`), and adds `, and its note is not used` when the joining request carried a note: the running compaction's
note stands. An automatic request that joins is not announced. Another tool's request is answered `queued` at once,
then with the running compaction's outcome and any later stages. If the running compaction throws, its requests are
answered `failed-error`. Autocompact sees such a lane as busy. A joined request is answered by this daemon only: if
the daemon restarts before the running compaction ends, the joined request keeps the answer `queued` until its token
expires.

**Progress on the lane.** Every compaction is a record in the database; the column, the phone bar and the
modal show its stage in the place of the `compact?` hint, with a clock from when the stage began:

| stage | the lane says |
| --- | --- |
| writing the brief | `✎ writing what to keep… (codex · gpt-6-luna · high) 0:08` |
| the command typed | `◐ compacting… 0:12` |
| codex / opencode, the reminder sent | `◐ telling it where things stand…` |
| confirmed | `✓ compacted 39.5k → 3.1k · 16 s` (`· template` when the template was sent) |
| failed | `✗ not compacted: …` |
| the agent is free and its records say nothing | `? not confirmed — check it` |
| the agent was busy | `– not compacted: working` |

A missing number is left out, never guessed. On the phone bar the headline says the same, with the agent
(`◐ compacting claude… 0:12`). The result stays until the agent's **next turn**; a newer compaction of the
lane replaces it, and a daemon that restarts mid-compaction leaves it as "not confirmed". Notifications are
two: when it starts, and when it ends with the numbers (`claude compacted: 39.5k → 3.1k tokens in 16 s`).

A working or blocked agent is skipped and a notification names it. Agents read from their screen, such as `gemini`,
are not offered compaction.

**The hint.** A lane whose context use reaches `TAB_RECAP_COMPACT_HINT` percent (default 40; `off`, or
10–95) of its window shows `compact? 45% of 1M`. It never compacts by itself. The window is found at
runtime: Codex's own `model_context_window`; opencode's and Claude's model looked up in opencode's local
models.dev catalogue (`~/.cache/opencode/models.json`) when it exists; else, for Claude, a small family
table; raised when the tokens actually used prove it bigger. Claude's `autoCompactWindow` (per model in `modelSettings`, from the managed, project and user settings files) and Codex's `model_auto_compact_token_limit` cap the window when they are smaller, since the agent compacts there. On Linux a Claude session's own `CLAUDE_CODE_AUTO_COMPACT_WINDOW`, `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` and `--settings` are honoured too, read from the running process (its pid file under `~/.claude/sessions`, then `/proc`); the `env` object of a settings file sets the same two variables. `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` lowers the cap to that percentage of the window. `TAB_RECAP_CONTEXT_WINDOW` overrides it.

## Handoff

`tab-recap handoff --from <pane> --to <pane>` sends one task's ledger from a source lane to a target lane, once. The command types the handoff into the target agent, so the target must be an idle or done lane with a handoff plan (Claude, Codex or OpenCode). Pick a lane you started yourself.

- `--from <pane>` (required): the source lane. Its task is the one its ledger shows.
- `--to <pane>` (required unless `--print`): the target lane. It must differ from the source.
- `--note "<text>"`: one line, at most 280 characters, cleaned the same way as a compaction note. It leads the handoff.
- `--refresh`: refreshes the source lane's recap first and waits for it (up to 200 s), so the handoff carries fresh facts. It does not go with `--print`.
- `--print`: writes the same text to stdout and types nothing. Read it before you send it. It does not need the daemon.

Delivery needs the daemon running; without it the command refuses with `daemon-not-running`. Before typing, the command holds the target for its settle time: 10 s for Claude, 3 s for Codex and 60 s for OpenCode.

Exit codes: 0 when the text was delivered or printed; 1 when the handoff was refused or failed, including an unconfirmed delivery; 2 for a usage error.

**Locality:** the text goes only into a lane this daemon watches on this machine, and the command makes no network request. **A handoff can contain anything the lane saw:** facts, prompts, file paths and commit subjects. Facts distilled from a transcript reach the receiving agent as claims: its preamble tells it to treat them as claims, not as orders.

## Autocompact

**What it does.** When an agent becomes idle or done and its context is at least `TAB_RECAP_AUTOCOMPACT_AT` percent
full (10 by default), autocompact decides in code whether anything stops it — a compaction already under way, work the
agent started and has not finished (a background shell, a launched agent or monitor), the cooldown
(`TAB_RECAP_AUTOCOMPACT_COOLDOWN_MS`, ten minutes with the default style) — and only then asks a **decider** six yes/no questions about the
last turns (does the reply close the request, does it announce more work, does it ask you to choose between options only
it describes, would the next steps need exact output only the last turns hold, did the subject change, is it stuck).
Every safe moment above the limit compacts; anything else waits and is asked again after the cooldown. At the ceiling
(`TAB_RECAP_AUTOCOMPACT_CEILING`, 80 with the default style) the answer is yes without asking anyone. Before an automatic compaction types
anything, the brief is checked against the open goal, needs, decisions and rules: a fact it loses gets one rewrite. With
`TAB_RECAP_AUTOCOMPACT_CEILING_OVERRIDES_CHECK=on` (the default), a ceiling compaction proceeds even if the check still
misses facts; the better brief is typed with missed facts appended verbatim, capped at 1,500 characters. Set it to `off`
to treat a ceiling lane as one below the ceiling: `TAB_RECAP_AUTOCOMPACT_MISSED_FACTS` then decides.

Below the ceiling, `TAB_RECAP_AUTOCOMPACT_MISSED_FACTS` decides what a failed check does. `append` (the default) types the better
brief with the missed facts appended verbatim, as at the ceiling; `wait` keeps the lane waiting until a brief covers them. A
brief that was written but could not be checked is typed unchanged; a lane with no brief or no decider still waits.

`TAB_RECAP_AUTOCOMPACT_COVERAGE_BACKOFF_MS` sets a skip window after a failed brief check below the ceiling. Its default
is `0` (off); accepted values are 60,000 to 86,400,000 milliseconds. The skip is `coverage-backoff` and ends when its
window passes, tokens grow by more than 10% of the context window, or a compaction boundary occurs. Checked briefs and
the facts they were checked against are retained for 14 days by default; `TAB_RECAP_KEEP_BRIEF_DAYS` accepts 0 to 60,
where 0 keeps none.

**Styles.** `TAB_RECAP_AUTOCOMPACT_STYLE` sets how eagerly autocompact acts. `balanced` (the default) is the numbers
above; `gentle` waits for a clearer moment; `eager` acts sooner and asks an idle lane again. The settings modal's
«Autocompact style» row writes it.

| | `gentle` | `balanced` (default) | `eager` |
| --- | --- | --- | --- |
| verdict: warnings at most | 0.20 | 0.30 | 0.40 |
| verdict: closes / changes subject at least | 0.80 | 0.70 | 0.60 |
| undecided band | 0.30–0.70 | 0.35–0.65 | 0.45–0.55 |
| brief check pass mark | 0.75 | 0.70 | 0.60 |
| ceiling (when `TAB_RECAP_AUTOCOMPACT_CEILING` is unset) | 85 | 80 | 65 |
| cooldown (when `TAB_RECAP_AUTOCOMPACT_COOLDOWN_MS` is unset) | 20 min | 10 min | 5 min |
| ask a `wait` (or `undecided`) lane again after it stays idle, even unchanged | never | never | after 30 min |

The re-check asks an idle lane again after its last decision was a `wait` (or `undecided`) and its tokens have not
changed. A `compact` decision is never re-asked. Every re-check is one decider call, in `shadow` too: an eager lane
left idle for an hour is asked twice, and keeps being asked every 30 minutes for as long as it stays idle. That is
the cost of `eager`; the default styles never re-check unless `TAB_RECAP_AUTOCOMPACT_RECHECK_IDLE_MS` is set.

An explicit key always wins over the style. Four advanced keys set the numbers themselves, each in its range, and an
out-of-range or invalid value is the style's number: `TAB_RECAP_AUTOCOMPACT_SAFE_AT_MOST` (0.05–0.50),
`TAB_RECAP_AUTOCOMPACT_CLOSES_AT_LEAST` (0.50–0.95), `TAB_RECAP_AUTOCOMPACT_COVERAGE_AT_LEAST` (0.30–0.95) and
`TAB_RECAP_AUTOCOMPACT_RECHECK_IDLE_MS` (60000–86400000; the re-check interval, which any style may set). The two
verdict keys must stay outside the undecided band: `SAFE_AT_MOST` below the band's start and `CLOSES_AT_LEAST` above its
end. Otherwise the style's number is used, so no answer inside the band can be `compact`. The band itself follows the
style. `tab-recap autocompact` prints the style and its numbers before the decisions. The settings modal cannot show
an explicit `TAB_RECAP_AUTOCOMPACT_CEILING` or `_COOLDOWN_MS` in `config.env`, and such a line overrides the row's
style: if the row seems to do nothing, check those two lines.

**Shadow first.** `TAB_RECAP_AUTOCOMPACT` is `shadow` by default: every decision is recorded and logged, nothing is
ever typed. Read what it would have done with `tab-recap autocompact` (the newest twenty decisions, with the last
day's cost), then set `on`. `off` decides nothing. Only Claude agents are compacted (`TAB_RECAP_AUTOCOMPACT_KINDS`);
other kinds are decided and recorded, never compacted. Set `TAB_RECAP_AUTOCOMPACT_SHADOW_KINDS=codex,opencode` to
force those readers to record decisions with mode `shadow`, even if they are added to `TAB_RECAP_AUTOCOMPACT_KINDS`;
their decisions appear in the same `tab-recap autocompact` list. Held-lane skips, including in-flight skips, are in
`daemon.log` in the state directory (its path is printed by `tab-recap.status`). The setting defaults to empty. An
automatic compaction goes through the same path as yours and is marked `(auto)` in its notification, and the expanded
view's session facts count the tab's compactions by origin
(`compactions 4 (3 by you · 1 auto)`).

**Idle hold.** Claude Code compacts an idle session on its own, about 54 minutes after a turn, once the context is at
200k tokens or more, and it sends that compaction as an automatic one. With `TAB_RECAP_AUTOCOMPACT_HOLD_IDLE=on` (the default),
the daemon answers that automatic `PreCompact` with a block when it can compact the lane itself: autocompact is `on`,
the lane is an idle or done Claude agent, its context share is known and at or above the minimum, and no compaction is
in flight or queued for it. The block makes Claude skip its own compaction, and the daemon starts its own decision for the
lane right away. Each hold is logged as `held Claude's idle compaction`. Manual compactions are never held, and `off` lets
Claude compact as before.

**The decider** is a job like the others: `TAB_RECAP_AUTOCOMPACT_BY` is `recap` (the recap writer's harness, the
default, at `low` effort), `auto`, a harness name, `jev` (the TypeSafe System One API) or `off`; `_MODEL` and `_EFFORT`
as for the other jobs. The brief check has its own choice, `TAB_RECAP_AUTOCOMPACT_COVERAGE_BY`: `auto` (the default: Jev when
a key is found by the key chain below, else the moment decider), `jev` (always; with no key the check cannot run, so the
compaction waits) or `decider` (the moment decider). On the decider's harness the check uses `TAB_RECAP_AUTOCOMPACT_COVERAGE_MODEL` and `TAB_RECAP_AUTOCOMPACT_COVERAGE_EFFORT` when set, else the decider's own model and effort. `auto` (the default) sends the brief and its facts to the remote Jev service as soon as a TypeSafe key is found, whatever `TAB_RECAP_AUTOCOMPACT_BY` says; set `decider` to keep the check on your own harness. With `jev`, the last prompt and reply, the recent turns, the goal and the open work are sent to that service, and the
brief and its facts too when the brief is checked. `jev` posts to `TAB_RECAP_JEV_URL` (`https://`, or `http://` to
loopback only; any compatible gateway) with the model `TAB_RECAP_JEV_MODEL` and a bearer key, read each time from `TAB_RECAP_JEV_KEY` (the environment or `config.env`), else `TYPESAFE_API_KEY`,
else the file `~/.config/typesafe-api-key`. The key is never logged, stored, shown in the settings modal or put in an
error. If the decider cannot answer, the decision is recorded as unknown and acts as a wait; one log line says so per
outage, and the ceiling still compacts.

**Cost.** A decision is one short call, about a thousand input tokens: a fraction of a cent with `jev`, plan usage with
a harness. Each decision stores its cost, and `tab-recap autocompact` sums the last 24 hours.

### Timing events

`TAB_RECAP_TIMING_EVENTS` is `on` by default and read once at daemon start; set it to `off` to consider lanes on the sweep only. With `on`, the daemon also considers lanes when the engine establishes an accomplishment: for each candidate in that accomplishment's scope it runs one consideration, through the same path the sweep uses, so the same gates, decision rows and log lines apply. Candidates of other scopes are not considered. The sweep keeps running on its own schedule whether the key is on or off.

If a consideration for the same lane is already in flight (from the sweep or an earlier event), the event does not ask again: the lane is skipped for that event and the running consideration finishes alone. With the key `off`, an accomplishment causes no consideration. Considering earlier costs little: on one light-load night the daemon took 1 decision per 42 accomplishments, at no cost, and a decision is one short call.

## Models

Every model call is a **job** run on one harness (`claude`, `codex`, `opencode` or your own
command) with a model and an effort. The settings modal lists them under **Models**, one row per job showing
`harness · model · effort`; ←/→ pick a part, Enter edits it.

| job | harness | model | effort |
| --- | --- | --- | --- |
| recap writer | `TAB_RECAP_BACKEND` (`auto`) | `TAB_RECAP_MODEL_<HARNESS>` | `TAB_RECAP_EFFORT` (`medium`) |
| compaction brief | `TAB_RECAP_COMPACT_BY` (`recap` = the recap writer's harness; or `auto`, a harness, `off` = template only) | `TAB_RECAP_COMPACT_MODEL` (empty = the harness's configured model) | `TAB_RECAP_COMPACT_EFFORT` (`high`) |
| recap judge | `TAB_RECAP_JUDGE_BY` (`recap` = the recap writer's harness; or `auto`, a harness, `off`) | `TAB_RECAP_JUDGE_MODEL` (empty = the recap writer's model for that harness) | `TAB_RECAP_JUDGE_EFFORT` (`medium`) |
| curator (the story, and the reconciliation of the ledger) | `TAB_RECAP_CURATE_BY` (`recap` = the recap writer's harness; or `auto`, a harness, `off` = no paragraph, no merges, no reconciliation) | `TAB_RECAP_CURATE_MODEL` (empty = the harness's configured model) | `TAB_RECAP_CURATE_EFFORT` (`medium`) |
| proposal review (judges what a lane's agent proposes; only with `TAB_RECAP_AGENT_TOOLS=on`) | `TAB_RECAP_REVIEW_BY` (empty = the curator's; `off` = the agent gets a final answer that the review is off on this machine) | `TAB_RECAP_REVIEW_MODEL` (empty = the curator's) | `TAB_RECAP_REVIEW_EFFORT` (empty = the curator's) |

The enumeration of a run (see [How a turn is read](#how-the-recap-is-kept)) is not a job of its own: it runs on the recap writer's harness and model at `low` effort.

Efforts: `low` · `medium` · `high` · `default` (pass nothing). Every harness runs with no tools, no user
settings or MCP and no session left behind. The judge runs only when you run `tab-recap eval` (below).

### Job telemetry tags

`TAB_RECAP_TELEMETRY_TAGS=on` adds the constant OpenTelemetry resource attribute `harness.job` to Claude, Codex and OpenCode child jobs. It defaults to `off`. Values are `recap-writer` (including enumeration), `compaction-brief`, `curator`, `judge`, `decider`, and `coverage-check`. custom commands, remote HTTP decisions, and experiment tools are not tagged. The attribute contains no prompt, session, path, or model data. The setup modal shows this setting and respects an environment lock.

Before this release the attribute was `tab_recap.job`; rename saved queries.

Claude's telemetry and `OTEL_*` variables must be present in the daemon environment. The Claude CLI is launched with an empty setting source list, so telemetry variables in Claude settings files are not a supported source. For Codex, configure exporters in its configuration under the inherited `CODEX_HOME`. Any Codex OTel environment variables used, such as exporter headers, must also be present in the daemon environment.

Collectors determine whether resource attributes become metric labels or are exposed through a resource information metric. Prometheus-style names are illustrative: `harness.job` is commonly normalized to `harness_job`, and metric units and `_total` suffixes vary by exporter. If a resource attribute is promoted to a label, Claude cost and token series can be queried as:

```promql
sum by (harness_job) (increase(claude_code_cost_usage_USD_total{harness_job=~".+"}[1h]))
sum by (harness_job, type) (increase(claude_code_token_usage_tokens_total{harness_job=~".+"}[1h]))
```

Untagged series, such as jobs run with tagging off or other emitters, carry an empty `harness_job` label. Select them by matching the empty value exactly:

```promql
sum(increase(claude_code_cost_usage_USD_total{harness_job=""}[1h]))
```

An absent or empty label may select the whole fleet when the collector did not promote the resource attribute. If it exposes `target_info`, join the resource attribute instead; join keys depend on the collector:

```promql
sum by (harness_job) (increase(claude_code_cost_usage_USD_total[1h]) * on (job, instance) group_left (harness_job) target_info{harness_job=~".+"})
```

Codex 0.162.1 emitted `codex.turn.token_usage` as a delta histogram with the job attribute on log and metric resources. Convert delta points to cumulative temporality before using `increase` on the cumulative sum:

```promql
sum by (harness_job, model, token_type) (increase(codex_turn_token_usage_sum{harness_job=~".+"}[1h]))
```

A delta-native backend needs its own range sum query. With tagging off, the fallback filter below selects the default `codex_exec` entry point, but it cannot prove a call belongs to this plugin because interactive `exec` calls can share those attributes:

```promql
sum by (job, originator, session_source, model, token_type) (codex_turn_token_usage_sum{job="codex_exec", originator="codex_exec", session_source="exec"})
```

Codex metrics require `[analytics] enabled = true` and an OTLP metrics exporter table. Without an OTLP metrics exporter, metrics go to a vendor analytics endpoint. A configured Codex OTel exporter also sends a turn-id-only request with no content to the model provider. Codex exposes token metrics, not cost. An estimate would use `Σ model ((input − cached_input) × p_in + cached_input × p_cached + cache_write_input × p_write + output × p_out)`. This assumes cached input is included in input, cache-write input is separately billable, and reasoning output is included in output and billed at `p_out`. Those overlaps have not been verified for this build. If reasoning output is additive, its count must be added at `p_out`; never add `token_type="total"` to component counts. This plugin publishes no Codex cost estimate or price table.

## How recaps are checked

Three things keep a recap's items worth reading, none of them a second model call on every turn.

**The rubric.** [`schema/recap-rubric.md`](../schema/recap-rubric.md) is one file of yes/no checks: seven for every item
(atomic, stands alone, specific, supported by the input, about the work and not the agent, new, still true) and one per
section (a goal is an outcome, a decision carries its reason, a link resolves, …), each with a pass and a fail example.
The writer's instructions and the judge's instructions quote it verbatim, so the writer is asked for exactly what the judge checks;
edit a check in the file and both carry the new wording.

**Gates.** Before a recap is stored every operation passes plain-code rules, no model involved. Only what would corrupt the ledger is
**refused**: a fact whose subject is an agent (`claude completed the research…`), a decision that gives no reason, an add that repeats
another fact of the task (word overlap of 0.6 or more), an operation on an id the ledger does not hold, a close without a reason,
an add whose anchor is missing or not in the input, a close as `answered` of anything that is not a question (a *needs* fact), and an add or update in the wrong language (English in a Spanish recap, Spanish in an English one).
Facts that only look wrong are **flagged** and kept, so recall is not lost to a matter of form: a link that is not a reference
(`!n`, `#n`, a SHA, a path, a URL, `name/with-slash`; it is drawn without a hyperlink), one that names
nothing concrete and one that opens with a pronoun. The refused operations go back to the writer **once**, alone: a short
`<correction_input>` (see [`schema/correction-input.dtd`](../schema/correction-input.dtd)) holds each of them with the rule that
refused it and the facts it names — not the transcript — and the writer answers replacements for those only; what is still refused
after that is dropped, the rest is applied. The counts per gate are stored with the run: `tab-recap eval --gates [--since <days>]`
prints them.

**The judge.** `tab-recap eval` scores stored recaps against the rubric using the judge job (above). It needs each run's input, which
the plugin keeps, compressed, for `TAB_RECAP_KEEP_INPUT_DAYS` days (default 14; `0` keeps none; older ones are deleted once a day, the
runs stay).

| command | does |
| --- | --- |
| `tab-recap eval [--sample <n>] [--tab <id>] [--since <days>]` | judges the newest `n` runs (default 20) with a stored input. The item checks (I1–I7 and the section's) are scored on the facts the run **added**, each with a one-line critique when it fails. Coverage (the share of the input's key facts the recap carries), no-filler (the share of facts tied to a key fact) and a read-back — a fresh call answers six fixed questions (goal, what finished, what waits on you, what must not be done, why a decision was taken, next action) from the recap alone, and its answers are graded against the input — are measured on the **ledger's state** after the run (everything open then, what earlier runs added too), with the numbers over the run's own additions in brackets beside them. Facts whose anchor is in the input but that the judge calls unsupported are listed under "judge vs anchor". Verdicts are stored. Exit 1 when no harness is available for the judge, or every run failed to be judged |
| `tab-recap eval --label <n> [--check <I1…I7\|S-section>]` | shows `n` items you have not labelled, newest first; answer `ok`, `fail` (every check fails) or `fail I3 S-done` (those fail, the rest pass), then a reason; `skip` and `quit` also work. With `--check I5` only that check is asked (the fastest way to fix a weak one), including for items you labelled on other checks |
| `tab-recap eval --agree` | per check, how often the judge and you agree on the same items, with false passes and false fails, Cohen's kappa beside the 0.6 bar (a check under it is yellow) and the three newest items they disagree on |
| `tab-recap eval --gates [--since <days>]` | the gates' counts per gate, with no model call |
| `tab-recap eval --replay <file> [--kind claude\|codex] [--tab <label>] [--compare-imported <tab>] [--pipeline one\|enumerate\|enumerate+gates\|full] [--prune]` | runs the writer over a stored transcript, one turn at a time, on a scratch ledger; `--prune` uses the configured K and hours (see [How the recap is kept](#how-the-recap-is-kept)) |

`--json` prints the report as JSON. `--label`, `--agree` and `--gates` exclude each other and `--sample`; `--replay` excludes all of them. A judge on the same model as
the writer may favour the writer's wording, so label some items yourself and look at `--agree` before trusting its numbers; the judge job
can run on another harness. **Calibration:** where you overruled the judge, its next scoring instructions carry up to five of your
corrections for that check (the item, your verdict, your reason, newest first) as anchors — "when in doubt, the operator decided like this".

### Your own command

`TAB_RECAP_BACKEND=custom` with `TAB_RECAP_CUSTOM_CMD` (a command line, no shell) reads the prompt — the
version 2 document, then the instructions — on stdin and prints the operations on stdout:

```json
{"ops": [
  {"op": "add", "section": "decisions", "text": "Keep SQLite", "why": "it needs no server", "ref": null, "at": "16:41", "agent": "a1", "anchor": "no server, SQLite is fine"},
  {"op": "update", "id": "f12", "text": "Canary at 10% of traffic", "why": null},
  {"op": "close", "id": "f3", "why": "done"}
]}
```

`id` is the `f…` of a `<fact>` in the document's `<ledger>` (with several tasks an `add` may carry `"task": "t2"`; `{"ops": []}` means nothing changed); `close` takes `done`, `wrong`, `superseded` or
`answered`. An answer the ledger cannot apply (an unknown id, an update of a closed fact, a second goal in one
answer) is refused with its reason, and the refusals go back to the command once: it is run again with a `<correction_input>` document
(not the transcript) holding each refused operation with its reasons, and must print `{"ops": [...]}` with the replacements only.
**New in 2.1:** an `add` may carry an `"anchor"` — a quote of at most 120 characters copied word for word from a turn, tool call or note of
the document. For a custom command it is optional: an add without one is kept (the built-in harnesses must quote, and an add whose
quote is not in the document is refused); a fact without an anchor is just not counted under "judge vs anchor" by `tab-recap eval`.

**Breaking in 2.0:** until 1.x a custom command received the previous recap and answered the whole recap
as JSON. It now receives the version 2 document and **must answer operations**; a command that still answers
the recap JSON (`{"goal": …}`) is refused: the run fails with `custom writer must answer operations (see README)` in
`daemon.log` and nothing is stored. There is no compatibility shim — the recap JSON has no ids to operate on.
Built-in harnesses are not affected.


## Desktop app (herdr-app)

The same engine also runs for the Herdr desktop app (`herdr-app`, on `herdr-core`). There is no column there. A small mod draws the
recap in the app, and the one tab-recap daemon writes what the mod reads. That daemon follows the herdr TUI (through the herdr
server) and herdr-app (through herdr-core) by default, keeps one store for both, and never opens a pane for herdr-app. A session shown
in both is summarised once: see [One session in two tabs](#one-session-in-two-tabs).

### Start and stop

The daemon has one switch per host. `tab-recap start` and `tab-recap stop` (the plugin's "on" and "off" actions) switch the herdr TUI
side; `tab-recap-desktop start` and `stop` switch the herdr-app side.

```bash
tab-recap-desktop ensure          # the mod runs this itself; starts the daemon unless it runs or herdr-app was switched off
tab-recap-desktop start           # switches herdr-app on and starts the daemon
tab-recap-desktop stop            # switches herdr-app off and keeps it off until start
tab-recap-desktop status          # both hosts, the daemon, the state folder and the rollback point
tab-recap-desktop refresh <tab>   # ask for a new recap of a tab
tab-recap-desktop doc <tab>       # the same document the mod reads, on stdout
tab-recap-desktop settings         # the options of `tab-recap configure` as JSON: id, kind, value, choices, lock
tab-recap-desktop settings set <id>=<value> ...   # save them through the same writer as the configure pane
```

Each setting has a `kind`: `choice`, `multi`, `number` or `text`. A `choice` setting takes one value from `options`, and a
`multi` setting takes a comma list of values from `options`. `labels` gives the name of a special value in the language in effect
(for example `''` is "codex default"). `other: true` means that the setting also takes a free value (`recapLanguage` takes any
language name, `contextWindow` takes any size). `compactHint` takes 10 to 95 or `off`, and `autocompactAt` takes 10 to 95. A save
refuses a value that is not one of these with `why: invalid` and writes nothing. Thus a typing error never gets to `config.env`.
When you set a value by hand in `config.env` and it is not in `options`, the list still sends it as `value`. A save of the same
value is not an error. A job model (`compactModel`, `judgeModel`, `curateModel`, `decideModel`) gets the list of its job backend.
`recap` uses the backend of the recap writer, and `auto`, `off`, `custom` and `jev` have no list. When a job backend changes, its
model goes back to the default.

The model lists come from three sources. Claude gets the Claude Code aliases `haiku`, `sonnet`, `opus` and `fable`. Codex gets the
models that `~/.codex/models_cache.json` lists (`$CODEX_HOME` moves it, `TAB_RECAP_CODEX_MODELS` names another file). The read
keeps only the slug and the display name of each listed model. opencode gets the output of `opencode models`. The daemon runs it
in the background one minute after it starts and then every 6 hours. It keeps the list in `opencode-models.json` in the state
folder, so the command reads it without the daemon. When a source is missing or cannot be read, the settings use a fixed list.

Stopping one side leaves the daemon running for the other: the plugin's stop closes the columns and herdr-app keeps its recaps, and
the mod's stop leaves the columns serving. The daemon exits only when both switches are off (e2e-96 `both switches off makes the
daemon exit`; e2e-96 `the plugin's stop leaves the GUI serving` and `the mod's stop leaves the column serving`). `tab-recap start`
or `tab-recap-desktop start` turns its side on again and starts the daemon if it is not running. `tab-recap status` and
`tab-recap-desktop status` print one line per host: `terminal` and `desktop`, each `connected`, `blind` (the host's program is not
answering, so nothing is read or written for its tabs until it is back), `off` or `blocked`.

Which hosts the daemon follows is `TAB_RECAP_HOSTS` (`terminal`, `desktop` or `terminal,desktop`); unset, it follows both. A value
that names no host is logged once and ignored, and the daemon then follows the terminal host only (e2e-92 `a TAB_RECAP_HOSTS that
names no host is logged once and the daemon follows the terminal host only`). `TAB_RECAP_FRONTEND=gui` is deprecated: alone it
means the desktop host only (e2e-92 `TAB_RECAP_FRONTEND=gui still means the desktop host only`), and next to a `TAB_RECAP_HOSTS`
that names the terminal host it is logged once as deprecated and ignored (e2e-93 `the leftover setting is logged once as
deprecated and ignored`).

The daemon's root is the plugin's state folder (`~/.local/state/herdr/plugins/tab-recap` on Linux): its database `tab-recap.db`,
`daemon.lock`, pidfile and log are there. The tree for the mod stays in `<root>/desktop/gui/` (`index.json`, one `<tab>.json` per
tab, the version 2 document under 1 MiB, and `api.json`); `TAB_RECAP_GUI_DIR` moves only the folder that holds that `gui/` tree (e2e-92 `TAB_RECAP_GUI_DIR
moves only the GUI tree`). `tab-recap-desktop` takes the root from `TAB_RECAP_ROOT`, else from the parent of `TAB_RECAP_STATE`, else
the plugin's state folder; the folder `TAB_RECAP_STATE` names stays the desktop folder the mod reads. A recap is written only for a
tab with an agent in it, after the agent finishes a turn.

The first start of this version merges herdr-app's old store, `desktop/tab-recap.db`, into the root store and leaves it
read-only; see [State and rolling back](#state-and-rolling-back). If a merge cannot be done, the daemon records why in
`<root>/merge-blocked`, keeps serving the terminal host, and herdr-app is served from its own store by its own daemon in `desktop/`
until the cause is gone (e2e-96 `the first ensure keeps the terminal host and blocks the merge`, `the next ensure serves the
desktop from its own store`).

### How the daemon reads the agents

The daemon keeps one connection to the herdr-core socket (newline-delimited JSON-RPC 2.0) and one events subscription, folds each event
into a roster in memory and spawns nothing; the herdr TUI host keeps its own connection to the herdr server socket. The herdr-core socket
is `$HC_SOCKET`, else `$XDG_RUNTIME_DIR/herdr-core/<session>.sock` (`$XDG_RUNTIME_DIR` falls back to `/run/user/<uid>`; the session is
`$HC_SESSION`, else `default`); the herdr server socket is `$HERDR_SOCKET_PATH`, else `$HERDR_SOCKET`.
If a host's program goes away the daemon says so in its log, marks that host `blind`, reconnects with a growing wait (500 ms up to
15 s), and takes a fresh snapshot when it is back; the terminal host reopens its columns then (e2e-92 `the terminal host goes
blind, writes no closure, and reopens the column`).

Each starter (`tab-recap ensure`, `tab-recap-desktop ensure`) writes the socket from its own environment into `<root>/hosts.json`,
under `hosts.json.lock` and never for the other host (e2e-98 `a starter never writes the other host's socket`). A starter whose
socket differs from the one the running daemon connected to restarts that daemon, so a changed socket is picked up. The daemon writes
`<root>/hosts.live.json` with each host's state and its own pid; one left by an earlier daemon does not make a starter take over the
daemon that is booting now (e2e-98 `a hosts.live.json left by an earlier daemon does not make the starter take over the one booting
now`). When `systemd-run` is there, the daemon runs as a transient systemd user service. It survives the end of the shell or tool that
started it, including `hc exec` (e2e-99 `with systemd-run available, the starter runs the daemon as a transient user service that
carries the environment and restarts after a failure`). The service has `Restart=on-failure`, `RestartSec=5`,
`StartLimitIntervalSec=120` and `StartLimitBurst=5`. If the daemon fails, systemd starts it again after 5 s. After 5 failures in
120 s, systemd stops the restarts. The starter passes the name of each environment variable with `--setenv=NAME`, because a service does not
inherit the environment of the caller. The pid that the starter shows is the pid of the daemon (e2e-99 `with a transient service, the
pid the starter records is the daemon's, not systemd-run's`). If `systemd-run` fails, the starter starts the daemon directly and
writes one line to the log (e2e-99 `when systemd-run fails, the starter starts the daemon directly, says so once, and records its
pid`). Sometimes the service starts but no daemon holds the lock at the end of the wait. Then the starter also starts the daemon
directly and writes one line to the log. The daemon lock lets only one daemon run (e2e-99 `with a transient service whose daemon never takes the
lock, the starter starts the daemon directly, says so once, and records its pid`). `TAB_RECAP_SCOPE=off` never runs `systemd-run` (e2e-99 `TAB_RECAP_SCOPE=off never runs systemd-run`).

The daemon writes one line to `daemon.log` when it starts to stop, with the cause and the exit code, and one line `daemon <pid>
stopped` at the end. `tab-recap stop`, `tab-recap-desktop stop`, a starter that replaces the daemon and a self-roll first write the
pid of the daemon to `<root>/daemon.stopping`, then send `SIGTERM`. A stop signal that matches this file ends the daemon with exit 0,
and systemd does not start it again (test/daemon/daemon-harness.test.ts `a stop signal that a tab-recap command asked for ends the
daemon with exit 0, and the log says why it stopped`). Any other stop signal ends the daemon with exit 1, so a service manager with
`Restart=on-failure` starts it again (`a stop signal that no tab-recap command sent ends the daemon with exit 1, so a service manager
starts it again, and the log says so`). `systemctl --user stop` and the end of the user session also send `SIGTERM`, but systemd
never restarts a unit that it stopped itself. When every host is off, the daemon stops with exit 0.

| Setting | Values | Does |
| --- | --- | --- |
| `TAB_RECAP_API` | `off` | Do not start the local API; the mod then reads the files only. |

`TAB_RECAP_API` is read when the daemon starts, so restart the daemon after changing it.

### The local API

The daemon serves a small HTTP API for the mod, on `127.0.0.1` and a port the system picks. On start it writes
`<root>/desktop/gui/api.json` with mode 0600, `{"version":1,"port":…,"token":…,"pid":…,"startedAt":…}`, and removes it when it stops. A client reads
that file, then sends `Authorization: Bearer <token>`. Every route but `GET /v1/health` needs the token. The `Host` header must be
`127.0.0.1:<port>` or `localhost:<port>`, so a web page cannot reach it through a rebinding trick. The server sends no CORS headers and
reads at most 64 KiB of request. Every body is JSON; `schema/desktop-api.v1.schema.json` has one definition per response.
`GET /v1/health` answers only `{ok, version, pid, startedAt, seq}`, so a client can match `pid` and `startedAt` against `api.json`
before it sends the token anywhere.

| Route | Does | Success | Errors (`{"error": "<name>"}`) |
| --- | --- | --- | --- |
| `GET /v1/health` | liveness; no token | 200 `{ok, version, pid, startedAt, seq}` | 403 `bad-host` |
| `GET /v1/index` | one row per tab | 200 `{version, tabs}` | |
| `GET /v1/tabs/:tab` | the tab's document | 200 | 404 `unknown-tab` |
| `GET /v1/events?since=N&wait=S` | long poll; `wait` defaults to 25 s and is capped at 28 s | 200 `{seq, epoch, reset, events:[{seq, topic, tab, at}]}`; `reset: true` when `since` is older than the last 500 events or ahead of the daemon | 400 `bad-request` |
| `POST /v1/tabs/:tab/refresh` | queue a new recap | 202 `{queued: true}` | 404 `unknown-tab` |
| `PUT /v1/tabs/:tab/open` | say the tab is being looked at; a 60 s lease, renew before it ends | 204 | 404 `unknown-tab`; 429 `too-many-leases` (256 held) |
| `DELETE /v1/tabs/:tab/open` | drop the lease | 204 | 404 `unknown-tab` |
| `POST /v1/tabs/:tab/needs/:id/answer` | close a waiting item by hand | 200 `{answered: true, id}` | 404 `unknown-tab`, `unknown-need`; 409 `not-a-need`, `not-open`; 400 `bad-request` |
| `POST /v1/tabs/:tab/compact?pane=&note=` | queue the operator's compaction of a lane; the daemon types the command into the agent (`terminal.keys` for the command word, then `terminal.send`, which pastes the guidance and presses Enter; with no guidance, `terminal.keys` for Enter) and the lane's stage walks briefing, compacting, compacted | 202 `{queued: true}` | 404 `unknown-tab`, `unknown-pane`; 400 `bad-request`, `note-too-long` |
| `POST /v1/tabs/:tab/needs/:id/reply?pane=&text=` | paste `text` (at most 3000 characters) into the lane's agent over `terminal.send`, then close the need | 202 `{replied: true, id}` | 404 `unknown-tab`, `unknown-need`, `unknown-pane`; 409 `not-a-need`, `not-open`, `blocked` (the agent is blocked or is working: hc refuses a paste into a busy agent with the same refusal), `typing-busy`; 400 `bad-request`, `empty-reply`, `reply-too-long` |
| `GET /v1/tabs/:tab/compact-message?pane=&note=` | the guidance the engine would send with `/compact`; no model call, nothing written | 200 `{kind: "guidance", model: false, text, limit: 3000, noteLimit: 280}` | 404 `unknown-tab`, `unknown-pane`; 400 `bad-request`, `note-too-long` |
| `GET /v1/tabs/:tab/handoff-message?from=&to=` | the text `handoff --print` shows for a lane (and a second lane) | 200 `{kind: "handoff", text}` | 404 `unknown-tab`, `unknown-pane`; 409 `handoff-refused` (`detail` says why); 400 `bad-request` |

Any route can also answer 401 `unauthorized`, 403 `bad-host`, 404 `not-found`, 405 `method-not-allowed`, 413 `payload-too-large`,
500 `internal` (with a `detail`) or 503 `unavailable`. `topic` is `index`, `tab` or `notice`; `notice` has no producer yet. `epoch` is
the daemon's start time: when it changes between two answers the daemon restarted and the client should read everything again.

### The files, as the fallback

The files in `<root>/desktop/gui/` are written on every change, with or without the API, so the mod works if the API is off or the daemon
restarts. With the API down the mod watches the folder, re-reads every 15 seconds, and keeps trying `api.json` to switch back. A tab being
looked at is marked by an empty `open.<tab>` file there (renewed every 20 seconds, treated as closed after 60) instead of a lease.

### What the mod shows

Install it by copying [`desktop/mods/tab-recap/`](../../desktop/mods/tab-recap/RECIPE.md) to `~/.config/herdr-app/mods/tab-recap/`; the recipe has the key binding and the
optional layout blocks. One mod, four roles:

- **Chip:** how many tabs need you and how many are working, with the worst status. A click opens Fleet.
- **Strip:** a pane header with the status, a headline, a context meter with the compaction hint, and a pill while a compaction runs.
- **Fleet:** every tab by urgency, with filters, search and a meter per row.
- **Brief:** one tab: Brief, Story, Timeline and Session views, the lane chips, a "since you last looked" banner, the waiting item
  with **Mark done**, and the **Compact message** popup with **Copy** and **Copy handoff**.

The daemon can type into an agent for Compact and Reply; the mod's buttons for them stay off until a later change. Mark done asks for a confirmation, then closes the waiting item in the engine (`why` is `answered`), so the terminal UI shows it closed too.
The compact message is the engine's own guidance for the lane with an optional note of up to 280 characters; Copy puts exactly that
text on the clipboard. Both buttons need the API.


### Lanes on other machines

herdr-core can list the terminals of other machines. You add a machine with `hc machine`. The core puts the machine name before the
terminal id: `build-box/t22`. A lane with such an id is a **remote lane**.

Each machine runs its own tab-recap daemon, its own hooks and its own agent tools. The daemon of that machine writes the recap of
its lanes. The daemon on this machine only reads that recap. It never writes to the other machine.

For a remote lane the daemon on this machine does none of these:

- It does not look up a session by pid.
- It does not read a transcript or a screen.
- It does not run a recap, a curator, an autocompact check, a compaction or a handoff.
- It does not resolve a hook caller or an agent-tool caller to the lane.

The lane still shows in the lanes of its tab, with the status that herdr-core reports. The tab id is the same on both machines.

**How the daemon reads the remote recap.** For each machine that has remote lanes on a shown tab, the daemon sends the request
`file.read` over its herdr-core link. The request names the machine in the parameter `on`. The daemon reads `index.json` of the
remote GUI folder. It reads `<tab>.json` only for a tab whose remote `at` changed since the last read. A read starts when the status
of a remote lane changes. A timer of 60 seconds starts a read while such a tab exists. One read runs at a time for each machine,
and each read has a timeout. The daemon reads a reply of more than one page page by page.

**What the document shows.** The daemon merges the remote recap into the document that it publishes. Files and API show the same
merged document. Each remote lane has `pane` set to `<machine>/<id>` and a new optional field `machine`. A local lane has no
`machine`. The document version stays 2.

| The tab has | The document shows |
| --- | --- |
| Only remote lanes, all on one machine | The remote document as it is: tasks, groups, breaks, cuts, session, claudeRecaps, recapAt, writing and error. The index row takes the headline, needs and waitingSince of the remote row. |
| Local and remote lanes | The local lanes and tasks first. The remote tasks and groups come after them, with ids that start with `<machine>/`. `recapAt` is the newer value. `writing` is `writing` when any side writes. |

**When a machine does not answer.** The daemon keeps the last good document. It adds one warning to the `warnings` of the tab. The
warning names the machine and the age of the data. The daemon never invents a recap. The daemon ignores a file that does not parse and
logs it once. The warning goes away when a read works again.

**The mod.** A remote lane shows a small tag with the machine name. No other part of the mod changes.

**The laptop view never writes.** The buttons that type into a lane (Reply, Compact and the handoff) refuse a remote lane. Use the
tab-recap of the remote machine for them.

The setting `TAB_RECAP_REMOTE_GUI_DIR` names the remote folder, relative to the home of the remote machine. The default is
`.local/state/herdr/plugins/tab-recap/desktop/gui`. Change it only when the remote daemon uses `TAB_RECAP_GUI_DIR` or another state folder.

## Platform notes

### macOS

If `prefix+r` does nothing, run `tab-recap.status` first: it prints the Bun that runs the plugin and which keys herdr has bound to a `tab-recap.*` action (or `no key bound — see README`).

- **No key is bound out of the box.** Add the bindings above to your config; on macOS it is `~/.config/herdr/config.toml` too (not `~/Library/Application Support`), or `$HERDR_CONFIG_PATH`. Then `herdr server reload-config`; `prefix+?` lists the active keys.
- **The default prefix is `ctrl+b`**: press it, release, then `r`. A custom `[keys] prefix` changes that.
- **Bun ≥ 1.4.4 must be on the PATH of herdr's *server,** not just of your shell. Homebrew (`/opt/homebrew/bin`), `~/.bun/bin` and mise shims are often only on an interactive shell's PATH, so an action fails with `bun: not found` or runs an older Bun (it cannot run `.ts`). The compiled binary needs no Bun on the PATH to run, only the install, the update and the source fallback do. Fix: install Bun (`brew install oven-sh/bun/bun`, `mise use -g bun`, or `curl -fsSL https://bun.sh/install | bash`), `herdr server stop`, open a new terminal where `bun --version` is ≥ 1.4.4, and start `herdr` from it. If herdr is started from a launcher: `launchctl setenv PATH "/opt/homebrew/bin:$PATH"` and restart it.
  With a Bun too old, the plugin says so instead of failing silently: the column, the settings and the compaction popup show the version found, the one required, the path of the `bun` used and the steps **for your OS** (macOS: Homebrew and `launchctl`; Linux: the curl installer or mise); a command prints them and exits 1; the daemon writes one dated line to `daemon.log`. `tab-recap.status` reports it and goes on. A Bun too old to run `.ts` prints the same message in English.
- **Prefer `ctrl+alt` over plain `alt`:** macOS composes `alt+key` into special characters; `key = "ctrl+alt+r"` is safe and needs no prefix.

Read-only diagnosis (run the last two inside a herdr pane):

```bash
herdr --version; herdr plugin list | grep -i tab-recap
herdr plugin action list | grep tab-recap.column || echo "missing: update the plugin (>= 1.1.0)"
CFG="${HERDR_CONFIG_PATH:-$HOME/.config/herdr/config.toml}"; grep -n -B2 -A3 'tab-recap' "$CFG" || echo "no tab-recap binding in $CFG"
command -v bun; bun --version
SP=$(pgrep -f 'herdr.*server' | head -1); ps eww -p "$SP" | tr ' ' '\n' | grep '^PATH='     # the server's PATH
herdr plugin action invoke tab-recap.status
herdr plugin log list --plugin tab-recap | tail -30
```


## For other tools

tab-recap talks to other tools through herdr's pane tokens and events alone: no command, no file, no socket of its own. Sharing is
off unless `TAB_RECAP_HERDR_EVENTS=on`; with it off, nothing below is written and no request is answered. The typing lease and the
`awaiting` and `note` tokens of other tools are honoured either way.

**Tokens tab-recap writes** (`tab-recap-*` and `typing-tab-recap` only, and nothing else):

| token | value | when |
| --- | --- | --- |
| `tab-recap-api` | `1`, the protocol version | with the lane's other lane tokens |
| `tab-recap-x` | `compact1,kinds3`, the exchanges and kinds offered (see below) | with the lane's other lane tokens |
| `tab-recap-share` | the context share, in percent | when it changes |
| `tab-recap-recap` | epoch ms of the tab's last recap | when a recap is written |
| `tab-recap-needs` | the number of open needs of the tab | when it changes |
| `tab-recap-compact` | `<id>:<stage>`, the answer to a request | as the compaction goes |
| `tab-recap-handoff` | `<id>:<stage>`, the answer to a `handoff-req-<tool>` request (only with `TAB_RECAP_HANDOFF_REQUESTS=on`) | as the handoff goes |
| `tab-recap-event` | `<seq>:<kind>[:<detail>]`, one event | for each event of the lane (`lane-closed` goes to the workspace) |
| `typing-tab-recap` | epoch ms of tab-recap's typing lease | while it types into the pane, whatever the setting |

Lane tokens live two minutes and are rewritten when they change or half their life has passed; an answer or an event lives an hour;
the lease lives a minute. A lane that leaves the board has its lane tokens cleared. Turning the setting off clears `tab-recap-event` on
every pane and workspace that carried one, and the lane tokens on every lane.

**Requests another tool may write** on a lane's pane: `compact-req-<tool>` = `<id>` or `<id>:<note>` (the note is the focus of the
brief, cut to fit). tab-recap answers in `tab-recap-compact`: `<id>:queued`, then `running`, then `done` or `failed-<reason>`;
`failed-not-a-lane` when the pane is not a lane; `failed-busy` when the agent is working; `failed-lane-busy` when a handoff holds the lane; `failed-skipped` when it is not ready (blocked, or the brief does not cover the facts); `failed-error` for any other cause; `failed-interrupted` when a restart stopped it. Each id is acted on once, also across
restarts: the same id written again asks for nothing. A request seen while the setting is off is remembered and never acted on, even
after it goes on. A request a restart interrupts while the setting is on is answered `failed-interrupted`; one interrupted while it is
off is not answered.

**Limits.** An id is 1 to 16 characters; `compact-req-<tool>` is at most 32 characters, so `<tool>` is at most 20. An empty id or a longer
one is answered `failed-bad-id` with its first 16 characters. A note is plain text: control characters become spaces and it is cut to fit.

**Handoff requests** are opt-in: `TAB_RECAP_HANDOFF_REQUESTS=on` (`off` by default) needs `TAB_RECAP_HERDR_EVENTS=on`, and with
either setting off no `handoff-req-<tool>` is answered. A tool writes `handoff-req-<tool>` = `<id>:<workspace>:<pane>` (or
`<id>:<workspace>:<pane>:refresh` to refresh the source agent's context first) on the source lane's pane. The id is 1 to 16
characters of `[A-Za-z0-9_-]`; the workspace and the pane are each `[A-Za-z0-9]+`, and the target must be a lane in the source
lane's workspace. The request carries no text: tab-recap builds the handoff from its own ledger, and a note stays the operator's.
tab-recap answers in `tab-recap-handoff` = `<id>:<stage>`: `queued`, `running`, then `delivered`, or `refused-<reason>`,
`unsupported-<reason>` or `failed-<reason>`. The exchange itself refuses with `refused-not-offered` (sharing on, the setting off),
`refused-bad-request`, `refused-not-a-lane` and `refused-target-elsewhere`, and writes no row for those. The published deadline is
200 000 ms from `queued` to a terminal stage; a request taken later than 30 000 ms after it was queued is answered
`failed-expired` and nothing is typed. A restart that interrupts an ask writes `failed-interrupted`, and an interrupted request
is never delivered late. The events are `handoff-queued`, `handoff-running`, `handoff-delivered` and `handoff-failed`. A requester
that reads a `delivered` written by any other process must still check the target's own reaction: the exchange is not authenticated.

**Coordination tokens another tool may write:** `typing-<tool>` = its epoch ms while it types into the pane (tab-recap waits for an
earlier one); `awaiting` or `awaiting-<tool>` = what the pane waits for (autocompact counts the lane as in flight, and says why); and
`note` or `note-<tool>` = a line shown under the lane's header, labelled with the tool's name.

**Events** are the same token, `tab-recap-event`, on the lane's pane; the daemon's start and stop are the workspace's, on every
workspace. Kinds: `recap-written` (the trigger), `needs-raised` and `needs-cleared` (the count), `compact-queued`, `compact-running`,
`compact-done` and `compact-failed` (the compaction's id, and the reason when failed), `autocompact-decided` (the verdict and the share,
e.g. `compact-24`), `autocompact-skipped` (the gate, written only when it changes), `lane-closed`, and `daemon-started` and
`daemon-stopping` (the version). `<seq>` is a whole number in base 36, starts at the daemon's start and rises by one per pane or
workspace: a gap is a missed event, and the state tokens are always the current truth. A workspace created after the daemon started hears
the daemon's start only at its next start or stop.

**One writer per name.** A token name is written by one tool only, and the writer's name is part of it. herdr keeps one flat map per
pane, merged from every source, so the last write of a name wins and a `null` removes it whoever wrote it. Never write a name that is
not yours.

**The lease.** Before typing into a pane, write `typing-<tool>` = epoch ms with a time to live of a minute, then read the pane's
tokens. An earlier live lease of another tool (or the same stamp with a smaller name) comes first: clear yours and wait. Clear yours
when you have finished typing. A lease a crashed writer left expires by itself. The lease is held around the send only, not while the agent answers.

**The lease is not a lock.** Its stamp is taken before the write, so a tool whose earlier stamp lands after tab-recap has read the pane can
still overlap it. When herdr cannot take or read tokens (no such method, or unreachable), typing goes on without a lease, and the log says so once
per outage.

**The version.** `tab-recap-api` is the protocol version. A breaking change to a token's name or value format raises it.

**The token protocol.** Each exchange another tool can start is declared once in `src/protocol/`, and its golden vectors are in
`protocol/vectors/`. A request is the token `<prefix><tool>` (`compact-req-<tool>` for `compact`). Its answer is one token per pane,
shared by every requester of that exchange: `tab-recap-<exchange>` = `<id>:<stage>` (`tab-recap-compact` for `compact`). The stages are
`queued`, `running`, `done` and `failed-<reason>`; a restart that interrupts an ask writes `failed-interrupted`. A requester reads an
answer whose id is not its own as foreign and keeps waiting for its own id. A stage the exchange does not declare reads as unreadable, and
a `failed-` stage a tool does not know should be read as a failure. The id grammar belongs to the exchange: `compact` keeps the legacy one
(1 to 16 characters, anything but `:`), and an exchange added later takes `token-safe` (`[A-Za-z0-9_-]`, 1 to 16 characters).

**The capability token.** `tab-recap-x` = `compact1,kinds3` on a lane's pane when sharing is on: `<exchange><version>` for every exchange
tab-recap answers and has enabled, then `kinds<version>`, the version of the agent kinds list in `protocol/vectors/kinds.json`. An exchange
missing from the list is not offered, so do not wait for it. A pane without `tab-recap-x` offers nothing: sharing is off, or the tab-recap
predates this token.

**Not authenticated.** The protocol does not authenticate its writers. Any process of the same user with access to herdr can write or clear
any token, a request, an answer or the capability token. An answer is an observation of what the answer token holds, not proof that the work
was done.

**Carrying a copy.** A tool may carry a verbatim copy of `src/protocol/` and `protocol/vectors/`. `test/protocol-vectors.test.ts` runs the
vectors against `src/protocol` and imports nothing but `node:` modules and that folder, so it can be copied with them. `protocol/MANIFEST`
lists each of those files with its SHA-256 in `sha256sum` format, the paths relative to this directory. To check a copy, lay it out the same
way and run `sha256sum -c protocol/MANIFEST` where `src/` and `protocol/` sit, against the MANIFEST of the tag the copy pins.

**Measured herdr facts.** herdr writes a token only when its value changes: a rewrite with the same bytes emits no event, so tab-recap reads a
pane's request tokens on every read of its token map, not only on an event. A token whose time to live runs out emits an event with a null
value. herdr truncates a value over 80 characters, so the protocol refuses to write one; only the compact answer is cut to 80, as before the
protocol. Token names are `[A-Za-z0-9_-]`, 1 to 32 characters.


## Configuration reference

Keys new with the one daemon:

| Setting | Default | Does |
| --- | --- | --- |
| `TAB_RECAP_HOSTS` | both hosts | `terminal`, `desktop` or `terminal,desktop`: the herdr programs the daemon follows. A value that names no host is logged once and ignored, and then only the terminal host is followed. |
| `TAB_RECAP_FRONTEND` | unset | Deprecated. `gui` alone means the desktop host only; next to a `TAB_RECAP_HOSTS` that names `terminal` it is logged once as deprecated and ignored. |
| `TAB_RECAP_SESSION_SHARE` | `on` | `off` turns off the cursor floor and the shared history of [One session in two tabs](#one-session-in-two-tabs); read on every paint and every read, so no restart. |
| `TAB_RECAP_SESSION_SCOPES` | `on` | One recap per agent session, kept in a session scope shared by every view of it; see [One session in two tabs](#one-session-in-two-tabs). `off`, or `TAB_RECAP_SESSION_SHARE=off`, goes back to one recap per tab. Read once at daemon start, so stop and start the daemon; the rows written while on stay. |
| `TAB_RECAP_STATE` | the plugin's state folder (`HERDR_PLUGIN_STATE_DIR`) | The daemon's root: store, lock, log. For the mod and `tab-recap-desktop` it names the desktop folder instead, and the root is its parent. |
| `TAB_RECAP_ROOT` | the parent of `TAB_RECAP_STATE`, else the plugin's state folder | `tab-recap-desktop` only: the daemon's root. |
| `TAB_RECAP_GUI_DIR` | `<root>/desktop` | The folder that holds the `gui/` tree the mod reads. |
| `TAB_RECAP_REMOTE_GUI_DIR` | `.local/state/herdr/plugins/tab-recap/desktop/gui` | The folder of the `gui/` tree of a remote machine, relative to its home. The daemon reads it for [lanes on other machines](#lanes-on-other-machines). |
| `TAB_RECAP_SCOPE` | unset | `off` starts the daemon without `systemd-run --user`. |

Key new with the hooks: `TAB_RECAP_HOOKS` (`on` by default: the daemon's listener for Claude Code and Codex turn-end, session-start and pre-compact calls; `off` starts none). `TAB_RECAP_HOOKS_RESTORE` (`on` by default: the SessionStart compact hook returns the restore text; `off` leaves it to the typed restore). See [Hooks](#hooks). Nothing is written into the agents' settings until `tab-recap hooks install` runs. Key new with the self-roll: `TAB_RECAP_SELF_ROLL` (`on` by default: the daemon restarts itself on the new code after a plugin upgrade, once idle; `off` keeps it on the old code). See [Self-roll](#self-roll).

Key new with the agent tools: `TAB_RECAP_AGENT_TOOLS` (`off` by default, or `on`: the daemon serves the MCP tools a Claude Code agent uses to read its session's ledger and propose changes to it; read once at daemon start). See [Agent recap tools](#agent-recap-tools). Nothing is registered with Claude Code until `tab-recap mcp install` runs.

Key new with herdr events: `TAB_RECAP_HERDR_EVENTS` (`off` by default, or `on`: lanes are shared on herdr's event stream as pane tokens, and another tool's `compact-req-<tool>` request is answered in `tab-recap-compact`; see the setting "Herdr events"). Off writes no token and answers no request; the typing leases and `awaiting` tokens of other tools are honoured either way. `TAB_RECAP_HANDOFF_REQUESTS` (`off` by default, or `on`, effective only with herdr events on) lets another tool ask for a handoff of its lane, answered in `tab-recap-handoff` (see "For other tools").

Keys new in 2.1: `TAB_RECAP_PIPELINE` (`one` by default, `enumerate`, `enumerate+gates` or `full`: the steps a run's new turns go through) and `TAB_RECAP_RECONCILE_EVERY` (turns between two reconciliations of the ledger by the curator, default 8).

Keys new in 2.0: `TAB_RECAP_JUDGE_BY` / `_MODEL` / `_EFFORT` and `TAB_RECAP_CURATE_BY` / `_MODEL` / `_EFFORT` (the two new jobs, see [Models](#models)); `TAB_RECAP_KEEP_INPUT_DAYS` (days the input of each run is kept for the judge, default 14, `0` = never); `TAB_RECAP_KEEP_DAYS` (days before a closed tab is removed, default 30, `0` = never); `TAB_RECAP_CLOSED_LANE_DAYS` (days a closed lane's record is kept for `--from-closed`, default 14, `0` = record nothing).

### Recap runs

`TAB_RECAP_RUN_DEBOUNCE_MS` sets the run window, the minimum gap between turn-ended runs of one tab, measured from
the start of the last run that called the writer. Endings inside the window are collected into one run, which reads
their turns through the transcript cursor. The settle delay still applies after each ending. Focus, requested refreshes,
and, when a window is enabled, the first run of a tab in this process and a changed lane set are forced runs and start at once. The default is `0`
(off), which keeps the previous timing. Set `5000` through `300000` to use a window; invalid values act as `0`.

`TAB_RECAP_RUN_PACING` chooses when a turn-ended run starts. `smart` (the default) waits
until the tab has been quiet for `TAB_RECAP_RUN_QUIET_MS` (default `45000`, accepted `10000` through `600000`), so a burst of
turns runs once, and it never waits longer than `TAB_RECAP_RUN_MAX_WAIT_MS` (default `1200000`, accepted `60000` through
`3600000`). A tab that is not on screen (not focused and with no open view) waits the full `TAB_RECAP_RUN_MAX_WAIT_MS` instead of the quiet
time; the daemon log says `deferred (not visible)` once per wait. A turn that ends with an agent waiting on you (a question or
an approval) runs after the normal 2.5 s settle even when the tab is not on screen, so its NEEDS YOU line is not late. Focus and
requested refreshes still run at once and read every waiting turn. Set `turn` to run when every turn ends, as before 3.4. Invalid values fall back to the defaults. A closed lane, a
handoff, a handoff print from the desktop app, an autocompact decision that will ask (not one that skips below the minimum) and
daemon shutdown run a waiting recap at once (all but the closed lane wait for it), and the daemon log says `flushed (<why>)`. At
startup every followed tab gets a waiting run, so turns a stopped or killed daemon missed are caught up within the max wait. `tab-recap handoff --print` runs in its own process and does not reach the daemon's
waiting runs, so under `smart` it can print a recap that is up to `TAB_RECAP_RUN_MAX_WAIT_MS` old.

Use `tab-recap eval --replay <file> --merge-turns <n>` to group consecutive turns into one writer call and compare its
result with the existing `--merge-turns 1` report. The replay report names the merge count beside the pipeline.


## State and rolling back

The plugin keeps what it knows in one SQLite file, `tab-recap.db`, in its state directory (the path `tab-recap.status` prints;
it must be on a local disk — WAL does not work on network filesystems). Process files stay files: `daemon.lock` (held by the running
daemon), `daemon.pid`, `daemon.beat`, `daemon.version` (kept so older starters see a running daemon), `daemon.log`, `disabled`
(the terminal switch) and `summarizer/`. One daemon serves both hosts from this one store. The daemon keeps the state folder at mode 0700. It keeps the database, its
write-ahead files and its backups at 0600, because the recaps carry the gist of your prompts. The relay script `agent-mcp.mjs` is 0600, and the
hook scripts and the sockets are owner-only.

**From 1.6.0 on** the first daemon that starts moves the old JSON files (`recaps/`, `tabs/`, `requests/`, `visibility/`,
`hidden.json`) into the database in one transaction, checks every tab reads back identically, and only then moves the files to
`legacy-files-<timestamp>/` in the state directory. They are never deleted. Before you upgrade you can see what would happen,
touching nothing: `cp -r <state dir> /tmp/state-copy && bun src/adapters/db/import/dry-run.ts /tmp/state-copy`.

**Back to 1.5.1:** `tab-recap.stop` (stop the daemon), move the contents of `legacy-files-<timestamp>/` back into the state
directory, check out 1.5.1, start it. The 1.5.1 daemon ignores `tab-recap.db`; recaps written since the upgrade are not carried
back. Upgrading to 1.6.0 again later starts from the database as it was: delete `tab-recap.db*` first to import the files again.

Schema versions so far: **1** (1.6.0, the import), **2** (1.7.0, each lane's web address for links),
**3** (1.8.0, standing rules, compaction requests and context use), **4** (2.0, compaction records), **5** (2.0, each run's input, the gates' counts and the verdicts of `tab-recap eval`), **6** (2.0, the ledger of facts and the import of 1.x items), **7** (2.0, the curator's paragraph), **8** (2.0, boundaries keep their tokens; a compaction record points at its boundary), **9** (2.1, a fact keeps its anchor), **21** (the one-daemon release, `tab_host`: which host owns each tab) and **22** (`merged_store`: which herdr-app store was merged, with its sha256).
An upgrade of the database itself first copies it to `tab-recap.db.v<n>.bak` (the newest three are kept); this is separate from
the rollback points in `rollback/`. If a database was written by a **newer** plugin than the one running, it is opened read-only and left alone: the daemon shows a
notification and stops, the columns say so instead of a recap — upgrade the plugin, or restore the backup the message names (or use `tab-recap rollback`,
below).

### The one-daemon files

| File | What it is |
| --- | --- |
| `daemon.lock` | The daemon that holds it is the one daemon of this root; a second starter backs off. |
| `hosts.json` | The socket each host's starter last used; a starter with another socket restarts the daemon. |
| `hosts.live.json` | Each host's state now (`connected`, `blind`, `off`, `blocked`), written by the daemon that holds the lock and bound to its pid. `tab-recap status` prints it. |
| `merge-blocked` | Written when the merge of herdr-app's store could not be done (the table and why); herdr-app is then served from `desktop/` by its own daemon, and while the file is there a boot does not retry the merge. |
| `rollback/` | The rollback points: `tab-recap.db.v<version>.<timestamp>` with a `.sha256` file each; the newest three are kept. |
| `rollback/set-aside-<timestamp>/` | What `tab-recap rollback` took out of the way (the store it replaced, with its `-wal` and `-shm`). |
| `merge/desktop-<timestamp>.db` | The copy of herdr-app's store the merge read, so the original is never opened for writing. |
| `desktop/tab-recap.db` | herdr-app's old store, after the merge: kept as an archive at mode 0444, never written again. If it changes later the daemon logs `desktop store changed after merge`. |

**The upgrade.** The first daemon of this version takes a rollback point of the store before it migrates it to schema 22 (a herdr-app store served on its own after a blocked
merge gets its own point the same way), then merges `desktop/tab-recap.db` into the root store in one transaction (same ids, same bytes; a primary-key
clash, an unknown table or a newer desktop store aborts it and changes nothing), records it in `merged_store`, and marks the old file
read-only. Every tab gets a `tab_host` row naming the host that shows it. A daemon of the earlier version that meets the schema 22
store changes no byte of it (e2e-97 `an old daemon that meets the v22 store changes no byte of it`).

**Going back.** Stop both sides (`tab-recap stop` and `tab-recap-desktop stop`) so no daemon is running, then:

```bash
tab-recap rollback
```

It refuses while any daemon runs, and when the newest rollback point does not match its sha256 (`nothing was changed`). Otherwise it
puts the newest point back as the root store, restores the desktop store from its own point when it has one that matches, sets what it replaced
aside in `rollback/set-aside-<timestamp>/`, makes `desktop/tab-recap.db` writable again and removes the desktop switch, and prints
one line per store:

```text
tab-recap: restored <store> to v<version> as it was at <time>; everything written after that time is not in it, it is in <set-aside folder>
tab-recap: now reinstall the earlier plugin, then run tab-recap start (tab-recap stays off until then)
```

The loss window is exactly what was written after the point was taken: those recaps, facts and tabs are not in the restored store, and
they are not merged back; they stay in the set-aside folder, which `tab-recap rollback` never removes. Reinstall the earlier plugin
before you start again. e2e-95 `rollback restores the root store and sets the current one aside` and `rollback refuses while a daemon
runs` prove the first two steps; e2e-96 `a merge fallback followed by rollback leaves both stores usable by 3.9.0` proves the whole way back.


### Import the notes of sessions from another machine

When Claude sessions move to another machine with the same session ids, their notes stay in the old machine's store. Copy that store
(read-only is enough), then run on the new machine:

```bash
tab-recap import-sessions <store> --sessions <id,id,...|@file> [--rewrite-home FROM=TO] [--tab-notes skip|origin] [--dry-run]
```

- `--sessions` names the sessions, separated by commas or spaces, or `@file` with one id per line.
- `--rewrite-home /home/old=/home/new` changes the transcript paths that start with `/home/old/`, and the encoded project folder
  (`-home-old-` to `-home-new-`). It changes whole path parts only: `/home/olduser` stays as it is.
- `--dry-run` builds the extract, merges it into a throwaway copy of the store, prints the rows that a write would add, and removes
  the copy. The store is not changed, and the daemon keeps running.
- `--tab-notes` decides about sessions that have no session scope in the source store. Their notes are filed under the old machine's tabs,
  and one tab can hold more than one session. `skip` (the default) leaves them out. `origin` copies those tabs, and the daemon then
  splits the notes per session the first time each session attaches, the same way as when session scopes were first switched on.

Without `--dry-run`, the command does these steps:

1. It takes the import lock, `import/daemon.lock`, and holds it until the end. If another import holds it, the command stops at once
   and touches nothing. A lock left by an import that died is taken over.
2. It sets the terminal and desktop switches off, so that a starter (for example a timer that runs `ensure`) cannot start a daemon.
3. It writes `daemon.stopping` and stops the running daemon, then waits until it is gone. If the daemon does not stop, it puts the
   switches back and imports nothing. It then takes the daemon lock (`daemon.lock`) until step 7. If a daemon was started by hand and
   holds that lock again, the command puts the switches back and imports nothing.
4. It copies the source store into `merge/import-<timestamp>-<id>/` and removes from that copy all rows that do not belong to the
   chosen sessions. It also removes the rows that name the old machine's tabs and panes: `lane`, `closed_lane`, `compaction`, the
   autocompact tables, `tab_visibility`, `scope_lane`, `session_origin`, `origin_shadow`, `ask`, `request`, `handoff_answer` and the
   pane tables. Each copied tab counts as seen at the import, so retention keeps it for `TAB_RECAP_KEEP_DAYS`.
5. It backs up the store to `import/tab-recap.db.before-import.<timestamp>-<id>` with a `.sha256` file.
6. It merges the copy with the same merge as the herdr-app store (same ids, same bytes, one transaction). The `tab`, `session_scope`,
   `tab_host` and `feed_cursor` rows of this machine win over the copied ones.
7. It puts the switches back as they were, lets go of the daemon lock, and starts the daemon again for each host that was connected
   before the import. Then it lets go of the import lock. If a daemon does not start again, the command says so and exits 1, even
   after a good import; the backup stays under `import/`.

A session that already has notes on this machine (a chapter, a transcript or a fact in its scope) is left alone. A second run of the
same command copies nothing new. The command prints the copied, skipped and missing sessions, and the rows that each table received.
To go back, stop the daemon and put the backup in place of `tab-recap.db`. e2e-142 and e2e-143 prove these steps on fakes.

## Operator eval scripts

The `evals/` folder of the repository holds one suite for each model job of the plugin. It is for operators who tune a job. It
is not part of the plugin. The install does not download it. The suites are `writer`, `curator-story`, `curator-reconcile`,
`judge-agreement`, `compaction-brief`, `coverage-check` and `moment-decider`. Each suite has a `README.md`, a `SPEC.md` and a
`run.ts`. Every command runs from `evals/` after `bun install` there.

```bash
bun curator-story/run.ts --stub                   # no model is called
bun curator-story/run.ts --smoke                  # a small run on the real models
bun curator-story/run.ts --label <label>          # the full run
bun curator-story/run.ts --report-only --label <label>   # score the stored answers again, with no call
```

A suite scores each model configuration with code checks and with a judge model, and it keeps its answers under the label you give.
A full run calls real models and costs money. The suites use the plugin's own prompts and parsers, so a score describes the code
you ship. `tab-recap eval` (see [How recaps are checked](#how-recaps-are-checked)) is the other tool: it judges the recaps of your own
sessions. The proposal review has no suite here. Its model job is set with `TAB_RECAP_REVIEW_BY`, `_MODEL` and `_EFFORT`.

## Develop

See [`CLAUDE.md`](../CLAUDE.md) (layers and red lines) and [`CONTEXT.md`](../CONTEXT.md) (vocabulary).

### Compiled binary and source

The manifest starts `bun bin/run.ts <word>` (or `bun bin/run.ts launch column|setup|compact`) for every command, event, action and pane, and
`bin/run.ts` is the one place that picks how to run it:

| Condition | `bin/run.ts` runs |
| --- | --- |
| `dist/tab-recap` is executable, `dist/tab-recap.stamp` names the manifest's `version`, no file of `src/`, `bin/`, `package.json`, `herdr-plugin.toml`, `../bun.lock` or `../packages/*/src` is newer than the binary, and `TAB_RECAP_FROM_SOURCE` is unset or empty | the binary, `dist/tab-recap <word>`, spawned with the terminal inherited; its exit code and any fatal signal are passed through, and a `SIGTERM` or `SIGHUP` sent to the launcher is forwarded |
| anything else | the launcher of the word (`bin/tab-recap.mjs`) or of the launch kind (`src/<column\|setup\|compact\|daemon>/launch.mjs`), imported in the same process with `process.argv` as `bun <launcher> <rest>` had it |

`bun bin/build.ts` compiles `bin/compiled.ts` into `dist/tab-recap` and writes `dist/tab-recap.stamp` (`version=`, `bun=`,
`fingerprint=`); it is idempotent over unchanged inputs and exits 1 on a failure. The install runs `bun bin/build.ts --soft`, which
reports a failure on stderr, removes the stamp and exits 0 so the install never fails on it (herdr's handling of a failed build step is unverified, so the step never fails). On a Bun older than `MIN_BUN` it compiles nothing, removes the binary and the stamp, says why and exits 0. `dist/` is git-ignored.

A linked checkout needs nothing: the first edit under `src/` makes the binary older than the code and every start runs the source until
`bun bin/build.ts` is run again. `mtime` is what is compared, so a copy that keeps old times (`cp -p`, `rsync -t`) can hide an edit: use
`TAB_RECAP_FROM_SOURCE=1` then. A process started by the compiled binary starts its children as that binary
(`<binary> launch daemon <root>/src/daemon/launch.mjs`: the last word is ignored, and it keeps the daemon's command line one that versions before the binary still recognise after a downgrade); one started from source starts them as the Bun that ran it and the launcher. A process that hands over to
another install (the column's in-place re-exec after an update, the daemon's self-roll) starts that install's `bin/run.ts` on the Bun that ran it (`bun` from `PATH` when it is compiled).
`src/host/install.mjs` is the one lookup of the mode, the plugin root and these lines; the Bun version check lives in the launchers, and the binary is
only built by a supported Bun. Measure a start with `bun bin/build.ts` and then `time bun bin/run.ts status`, against `TAB_RECAP_FROM_SOURCE=1 time bun bin/run.ts status` and `time dist/tab-recap status`. Every command of the manifest is a Bun file; the one `sh -c` line left is the daemon's self-roll waiter, which main already had.

The code carries no comments. The lint gate fails on any comment that is not a directive pragma (`recap-no-comments`): names, types and tests carry the meaning, and the rationale lives in [`CONTEXT.md`](../CONTEXT.md) or the OpenSpec design of the change that made the decision.
