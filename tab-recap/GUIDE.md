# Tab Recap: user guide

A **recap column** pinned to the right of every herdr tab that has a coding agent in it. It keeps a
**ledger of facts** about the session — the goal, what is happening now, what needs you, what is done,
decisions with their reasons, next steps, the rules you gave and links — and the column shows the
open ones, in the same eight sections, kept short, so a long session never loses its thread. A fact that
is finished is not thrown away: it is closed with a reason and stays in the story, which the
[expanded view](#the-expanded-view) shows in full. A coding agent of your choice writes the facts at
the end of each turn. Every merge request, commit, branch, file and URL in them is a
link you can open with Ctrl-click. It only reads transcripts; it never types into an agent on its own —
the exceptions are the [compaction](#compact-an-agent) you ask for, the `tab-recap handoff` you ask for, and, only when you set it to `on`,
[autocompact](#autocompact).

Every item is held to one [rubric](schema/recap-rubric.md) (atomic, specific, about the work, with the reason for a
decision, …). Plain-code gates refuse what fails it before the recap is stored, and `tab-recap eval` scores stored recaps against it —
see [how recaps are checked](docs/REFERENCE.md#how-recaps-are-checked).

<p align="center">
  <img src="docs/screens/column-en.png" alt="The recap column: who is in the tab, then the tab's recap" width="340">
  <img src="docs/screens/column-es.png" alt="The same column in Spanish" width="340">
</p>

On a phone (a narrow tab) you get a one-row **bar** along the bottom instead: a status dot per agent
and one headline. Tap it to open the [expanded view](#the-expanded-view).

<p align="center">
  <img src="docs/screens/bar-en.png" alt="The one-row bar" width="460">
</p>

## Requirements

- herdr ≥ 0.9.0 (Linux or macOS)
- Bun ≥ 1.4.4 (runs the TypeScript directly, nothing to build; no Node fallback)
- at least one coding agent on your `PATH`: `claude`, `codex` or `opencode` (or your own
  command, see [Who writes the recap](#who-writes-the-recap))
- optional: [`glow`](https://github.com/charmbracelet/glow), for nicer Markdown

## Install

```bash
herdr plugin install crisap94/herdr-plugins/tab-recap
herdr plugin action invoke tab-recap.start
```

`start` turns it on, and it stays on across herdr restarts. Working from a checkout? Use
`herdr plugin link ./tab-recap` instead of `install`.

The install compiles the plugin into one binary (`dist/tab-recap`, about 115 MB) so that every command and column starts
about three times faster (a `status` took 100 ms instead of 340 ms on a busy machine). If the compile fails or the binary is out of date, the plugin runs from its source with Bun, a little slower
and otherwise the same. `status` shows which one runs: its `bun` line names the binary's path when the plugin is compiled.
To rebuild by hand, run `bun bin/build.ts` in the plugin's folder; to run the source whatever the binary says, set
`TAB_RECAP_FROM_SOURCE=1` in the environment of herdr's server.

One daemon serves the herdr TUI and, if you use it, herdr-app (the desktop app, through its mod), from one store. `start` and `stop`
switch the herdr TUI side only; `tab-recap-desktop start` and `stop` switch the herdr-app side. Stopping one leaves the daemon
running for the other, and it exits when both are off. A session that both programs show is summarised once, and each tab shows the
other tab's open tasks under its own, read-only ([how it works](docs/REFERENCE.md#one-session-in-two-tabs)).

## First run

Open a tab with a `claude` or `codex` agent. Within a moment a narrow column appears on the right;
it fills in when the agent finishes its first turn (or press `r` in the column to write it now).

Open the settings:

```bash
herdr plugin action invoke tab-recap.configure
```

<p align="center">
  <img src="docs/screens/setup-en.png" alt="The settings modal" width="560">
</p>

Pick the agent and model and the languages. Press **`t`** to run a test with the
current choices (it shows ✓ and how long it took, or why it failed), **`s`** to save, **`q`** to
close. Changes apply to the next recap.

The plugin binds no keys by default. To hide and show columns and to compact an agent with a key,
add this to `~/.config/herdr/config.toml`:

```toml
[[keys.command]]
key = "prefix+r"
type = "plugin_action"
command = "tab-recap.column"      # hide / show this tab's column

[[keys.command]]
key = "prefix+shift+r"
type = "plugin_action"
command = "tab-recap.columns"     # hide / show every column

[[keys.command]]
key = "prefix+shift+c"
type = "plugin_action"
command = "tab-recap.compact"     # compact the focused agent
```

Use any free keys (`prefix+c` is herdr's own "new tab", so avoid it). Then run
`herdr server reload-config`. The same way you can bind `tab-recap.configure` (the settings) or
`tab-recap.refresh` ("recap this tab now").

## Everyday use

- **Column** (wide tabs): the recap, always visible. By default it appears for `claude`, `codex`
  and `opencode` agents.
- **Bar** (tabs narrower than 110 cells, like a phone): one row along the bottom.
- **Tap** the bar or the column, or press **Enter** in the column, to open the [expanded view](#the-expanded-view)
  as a modal over everything. **`q`** or **Esc** closes it.
- In the column or the modal: **`j`/`k`** or the arrow keys scroll, **Space**/**`b`** page down/up,
  **`g`**/**`G`** jump to top/bottom, **`r`** writes a new recap now, **`c`** compacts the focused
  agent.
- **Ctrl-click** a reference (`!252`, a commit, a branch, a file, a URL) to open it in your browser.
- A lane that has used 40 % of its context shows **`compact? 45% of 1M`**: a hint, nothing more.
- Facts are written at the end of each turn, when you focus a tab whose recap is stale, and on
  `r`.
- One ledger per task, covering all the agents that work on it; a tab whose agents work on unrelated
  things gets one task each.

The same views are available as actions: `tab-recap.show` (the modal), `tab-recap.refresh`
(recap this tab now), `tab-recap.column` (hide or show this tab's column) and `tab-recap.columns`
(all columns). Hiding is remembered across restarts and recaps keep being written.

## One session, one recap

An agent session has one recap of its own. Every tab that shows it, in the herdr TUI or in herdr-app, shows the same open items,
written once per turn whichever tab ends it. A tab that starts showing a session already followed elsewhere shows those items at once.
The recap names the tab where the session was first followed.

- **First time.** When a session's recap opens, it starts from what every tab that showed the session still has open, each part of the
  conversation counted once. Items a closed tab had put away stay put away.
- **A pane moves to a new session** (`/clear`, a fork, a new agent): the tab's open items move with it. If another tab still shows the
  old session, the items then exist in both sessions' recaps and are closed separately, as each tab's own copy is.
- **Cost.** A session that a large tab summarised carries that tab's items in every view, so its recap call carries more text: one
  measured session went from about 186 KB to about 298 KB per call, and a smaller one from about 20 KB to about 71 KB.
- **Going back.** `TAB_RECAP_SESSION_SCOPES=off` (or `TAB_RECAP_SESSION_SHARE=off`), then `tab-recap stop` and start, returns to one
  recap per tab. The rows written while it was on stay and come back when it is on again.

## What the recap is

The recap is a ledger of **facts**, each one line (16 words at most) in one of eight sections: goal, now,
needs you, done, decisions, next, links and rules. A fact has a time (when it first appeared and when it was
last confirmed), and a **decision** always has its reason. At the end of a turn the writer is shown the
facts that are still open and the new part of each agent's transcript, and answers with operations —
*add* what is new, *update* what changed, *close* what finished, was wrong, was replaced or was answered —
instead of writing the whole recap again. A closed fact keeps its reason and its time.

- **The column and the bar** show the open facts: the newest of each section, with the same caps as ever
  (now 3, needs 3, done 5, decisions 3, next 5, links 6, rules 5). The caps only decide what is *drawn*;
  nothing is lost.
- **The expanded view** shows all of it.
- Upgrading from 1.x keeps what you had: the lines your recaps carried are imported as facts, and what the
  column showed before is what it shows after.

## The expanded view

Where the column is a short summary, the **expanded view** (Enter or a tap on the bar or the column, `tab-recap.show`)
shows everything that happened, with no model call to wait for — it is another way of drawing the same facts:

- **Goal · Now · Needs you** — each question says how long it has waited (`waiting 25 min`), oldest first.
- **Timeline** — what got done and what was closed, newest first, with the time of each (a date line when
  the day changes) and, for a fact that closed without being done, why (`closed: wrong`). Where the session
  broke it draws a gray line across the column: `── compacted 800k → 14k · 16 s ──` (the tokens and the time
  when the agent's records say them, `── compacted ──` when they do not, never a guess) or
  `── new session ──` when a new conversation began in the same pane.
- **Decisions** with their why on the next line · **Next** · **Rules** · **Links**.
- **Session** — computed from the store, never written by a model: when the tab started and for how long, the
  turns by cause, the compactions with their tokens (`800k → 14k`) and the **chapters**
  (`compactions 2 (800k → 14k · 39k → 3k) · chapters 3`), each agent's share of its context window, the
  repository and branch, the files edited most. A line whose data is not known is left out.

From 140 cells wide it is two columns (the story on the left, the reference on the right, scrolled
together); narrower, one column in that order. The keys are the modal's: `j`/`k`, Space/`b`, `g`/`G`, `r`, `c`,
`s`, `q`.

<p align="center">
  <img src="docs/screens/expanded-en.png" alt="The expanded view: goal, now, what needs you, the timeline with its breaks, decisions with their reasons and the session facts" width="760">
</p>

A **curator** also runs when the view opens and the facts changed since it last ran (at most once per five
minutes per task): it closes leftover near-duplicates as *merged* into the fact that says it better, and writes
a short "session so far" paragraph (at most 120 words) shown at the top. The view never waits for it: it shows
the last paragraph and `updating…`, and redraws when the new one is stored. The curator is a job in the
settings' **Models** group (`TAB_RECAP_CURATE_BY` / `_MODEL` / `_EFFORT`; by default the recap writer's harness
at medium effort; `off` turns it off).

The curator also **reconciles** the open facts with the newest turns every `TAB_RECAP_RECONCILE_EVERY` turns (default 8), after
a compaction and when the view opens after new turns: it may update a fact, close it as done, wrong, superseded or (for a question
waiting on you) answered, or merge duplicates — never add one — and only on a quote of the turns that shows the change, so a
summary that leaves a fact out never closes it.

## Clickable links

References in the recap are real links (OSC 8 hyperlinks, which herdr opens on Ctrl-click, also when
a link wraps). They keep their short text:

| the recap says | opens |
| --- | --- |
| a full URL | that URL |
| `!252` / `#12` | the merge request (GitLab) / the pull request (GitHub) |
| a commit like `ca9a099` | the commit |
| `` `feat/cart` `` | the branch |
| `` `src/cart.ts` `` | the file on the agent's current branch |

The web address comes from the repository's `origin` remote (SSH remotes become https; a token in the
remote is never stored or shown); github.com gets GitHub paths, any other host GitLab paths. When the
agents of one task work in different repositories, only full URLs are linked.

## Compact an agent

Long sessions get compacted, and the agent's own summary decides what survives. tab-recap can steer
it: press **`prefix+shift+c`** (your binding), or **`c`** in the column, or run `tab-recap.compact`.

1. A small popup asks for an **optional note** (up to 280 characters) — what must not be lost. Enter with nothing skips it,
   Esc cancels.
2. The recap is refreshed, and the **focused agent** gets — only if it is idle — a message in your own
   words (it never learns that a recap or plugin exists) asking it to keep, in this order: your note,
   the goal, decisions and why, questions waiting for you, unfinished work and next steps, rules you
   gave it, and exact references.
3. **Claude** runs `/compact` with that guidance. **Codex** and **opencode** run their own `/compact`,
   then get one short "here is where we stand, reply ok" message.

While it runs, the agent's header in the column (and the headline of the phone bar) shows where it is, in
place of the `compact?` hint: `✎ writing what to keep… (codex · gpt-6-luna · high) 0:08`, then
`◐ compacting… 0:12`, then (Codex, opencode) `◐ telling it where things stand…`, and at the end
`✓ compacted 39.5k → 3.1k · 16 s` (`· template` when the brief could not be written and the template was
sent), `✗ not compacted: …`, `? not confirmed — check it` or `– not compacted: working`. The tokens and the
time are what the agent's own records say; a number they do not give is left out. The result stays until
the agent's next turn. A word like "tab" or "recap" is only kept out of the message when the agent's own
conversation never uses it.

The brief is written from the agent's whole ledger — every fact, open and closed, with its reason and its
times — not from the latest recap alone. Facts that were finished before the agent's last compaction (or
before a new conversation began in its pane) are marked **settled**: the brief names them in one line, so the
agent's new summary does not re-open them.

A working or blocked agent is never typed into: it is skipped and you are told. A lane whose context
passes 40 % of its window shows `compact? 45% of 1M`; the window is read from the agent itself where it
says (Codex), from opencode's local model catalogue, or from a small table for Claude, and corrected
by what has been seen. `TAB_RECAP_COMPACT_TARGET`, `TAB_RECAP_COMPACT_HINT` and
`TAB_RECAP_CONTEXT_WINDOW` change who is compacted, the hint threshold and the window.

## Autocompact

tab-recap can also compact an agent by itself, at a moment when nothing is half done. It is **off the leash only if
you say so**: the default, `TAB_RECAP_AUTOCOMPACT=shadow`, records and logs every decision and never types. Read the
decisions with `tab-recap autocompact` (newest twenty, with the last day's cost), then set `on` — or use the settings
modal's Autocompact rows.

When an agent is idle and its context is past `TAB_RECAP_AUTOCOMPACT_AT` (10 %), and it has no background work
running and no compaction under way, a small **decider** answers a few yes/no questions about the last turns: did the
reply finish the request, is the agent about to continue, is it waiting for you to choose, would the next steps need
exact output only the last turns hold. Only a safe moment compacts; at `TAB_RECAP_AUTOCOMPACT_CEILING` (80 %) it
compacts without asking. The brief is checked against your goal, open questions, decisions (with their reasons) and
rules first, and a brief that loses one is written again once, then not used. Claude agents only, by default.
Decisions are also taken when a piece of work finishes, not only on the timer; set `TAB_RECAP_TIMING_EVENTS=off` to keep the timer only.

The decider is the recap writer's harness at low effort, or the TypeSafe `jev` API
(`TAB_RECAP_AUTOCOMPACT_BY=jev`). With `jev`, the last prompt and reply, the recent turns, the goal and the open work go to
that service, and the brief and its facts too when the brief is checked. The brief check has its own decider,
`TAB_RECAP_AUTOCOMPACT_COVERAGE_BY`: `auto` (the default: Jev when a key is found, else the moment decider), `jev` or `decider`. `auto` (the default) sends the brief and its facts to the remote Jev service as soon as a TypeSafe key is found, whatever `TAB_RECAP_AUTOCOMPACT_BY` says; set `decider` to keep the check on your own harness. The key is read from `TAB_RECAP_JEV_KEY`, else `TYPESAFE_API_KEY`, else
`~/.config/typesafe-api-key`, and is never logged or shown. A decision costs a fraction of a cent. Details and every
key: [tab-recap/docs/REFERENCE.md](docs/REFERENCE.md#autocompact).

## Hooks

Claude Code and Codex can call tab-recap themselves: at the end of each turn (`Stop`), when a session starts
(`SessionStart`) and before a compaction (`PreCompact`). The daemon then writes that tab's recap once per turn, at the
turn's end. The listener is on by default (`TAB_RECAP_HOOKS=on`), but nothing is written into your agents' settings
until you run the install yourself, once per harness:

```bash
tab-recap hooks install               # both harnesses
tab-recap hooks install --harness claude
```

`tab-recap hooks uninstall` takes the entries out again. The install writes `~/.claude/settings.json` and
`~/.codex/hooks.json`. Codex asks you to trust the new hooks on its `/hooks` screen before it runs them. The daemon
reads `TAB_RECAP_HOOKS` at start, so restart it after changing the key. A session the daemon does not follow gets no
recap and no engine call, and if the daemon is down the hook does nothing: the agent carries on as if tab-recap were
not there.

## Let the agent read and propose

A Claude Code agent in a lane can read its own session's recap and propose changes to it: close a fact that is done, or add
one it holds. It does this through MCP tools (`recap_open`, `recap_search`, `recap_propose_close`, `recap_propose_add`,
`recap_proposals`). The agent only proposes. The plugin reviews every proposal with a model and applies the accepted ones;
a rejected one comes back to the agent with the reason. The feature is off by default:

```bash
# in config.env: TAB_RECAP_AGENT_TOOLS=on, then restart the daemon
tab-recap mcp install
```

`tab-recap mcp uninstall` removes the registration and the script, also when the key is `off`. Run `tab-recap mcp install` again to repair a registration that points at another path. Start a new Claude Code session after the install.

The agent names a fact by its short id (`#` and six or more hex characters), which the notes it gets back after a compaction
carry. A proposal goes to a review job (`TAB_RECAP_REVIEW_BY` / `_MODEL` / `_EFFORT`, by default the curator's) that judges it
against the session's facts and the last turns, and answers `accepted`, `rejected` or `asked` with a reason. The agent waits up
to 45 seconds for the answer; a later one is listed by `recap_proposals`. At most five proposals are pending per session, at most 20 are
reviewed per session in any hour, and at most three rounds follow one proposal (counted over the whole chain). With
`TAB_RECAP_REVIEW_BY=off` the agent is told that the review is off. The agent reads the notes that are open and those closed in
the last two hours. The goal and the rules are never changed by a proposal. The
agent's own Bash and Read tools can still read the state folder, so add deny rules for it to `~/.claude/settings.json`; the
rules and the details are in [Agent recap tools](docs/REFERENCE.md#agent-recap-tools).

## Chapters and how long things are kept

A session breaks when an agent compacts its context (Claude's `compact_boundary`, Codex's `compacted` row,
opencode's compaction answer) or when a new conversation starts in the same pane. The plugin records each
**boundary** from the agent's own records, with the time the record carries; a compaction you asked for
through the plugin is marked *manual* and linked to its record, the others *auto*. A boundary closes the
current **chapter** and starts the next one.

A tab you have not seen for `TAB_RECAP_KEEP_DAYS` days (default 30; `0` keeps everything) and that has no
column open is removed by the daemon's daily retention pass, with its facts, runs, chapters and compaction records. A tab seen
within that period is never touched.

## Who writes the recap

By default (`auto`) the first agent found on your `PATH` writes it, in this order: `claude`,
`codex`, `opencode`. To choose, use the settings modal (`tab-recap.configure`), or from a checkout:

```bash
bun bin/tab-recap.ts backend codex gpt-6-luna   # an agent and, optionally, a model
bun bin/tab-recap.ts backend auto               # back to the default
```

Each agent remembers its own model; leave it empty
for the agent's default. `opencode` wants `provider/model`. The writer runs at **medium effort** by
default (`TAB_RECAP_EFFORT`: `low`, `medium`, `high`, or `default` to leave it to the agent; `low` records
choices as open questions instead of decisions, measured), and
Codex without the agent features a recap never needs.

The writer receives one XML document (version 2) per run — the tab's agents with their repository and
branch, the **ledger** (the open facts of each task and the ones closed in the last two hours, each with an
id), the agents' own summaries, and each new prompt, reply and tool call with its time — defined by
[`tab-recap/schema/recap-input.dtd`](schema/recap-input.dtd). It answers **operations** on the ledger (`add`, `update`, `close`), not a whole new recap; see
[How the recap is kept](docs/REFERENCE.md#how-the-recap-is-kept).

**Your own command:** set `TAB_RECAP_BACKEND=custom` and `TAB_RECAP_CUSTOM_CMD` to a command line
(no shell) that reads the prompt (the document, then the instructions) on stdin and prints on stdout the
JSON answer the instructions ask for:

```json
{"ops": [
  {"op": "add", "section": "decisions", "text": "Keep SQLite", "why": "it needs no server", "ref": null, "at": "16:41", "agent": "a1"},
  {"op": "update", "id": "f12", "text": "Canary at 10% of traffic", "why": null},
  {"op": "close", "id": "f3", "why": "done"}
]}
```

`close` takes `done`, `wrong`, `superseded` or `answered`; `id` is the `f…` of a `<fact>` in the `<ledger>` (`f1`, `f2`, …); `{"ops": []}` means nothing changed.

> **Breaking change in 2.0 for custom commands.** Before 2.0 a custom command received the previous recap and
> answered the whole recap as JSON. It now receives the version 2 document and **must answer operations**;
> a command that still answers the old recap JSON (`{"goal": …}`) is refused: the run fails with
> `custom writer must answer operations (see README)` in the daemon log and nothing is stored. There is no compatibility mode: the old JSON has no ids to operate on. The built-in
> harnesses are not affected.

## How recaps are checked

Quality is measured, not assumed. A **rubric** ([`tab-recap/schema/recap-rubric.md`](schema/recap-rubric.md))
lists yes/no checks for every fact — one thing, understood on its own, specific, supported by what the writer
saw, about the work rather than the agent, new, still true — and for every section (a decision has its
reason, a link resolves, a *needs* is something you can answer). The writer is asked for exactly what the
rubric says, and plain-code **gates** enforce the mechanical parts on every answer, with no model call: a
fact about the agent instead of the work, a decision without a reason, a duplicate of a fact already in the
ledger or a fact that does not quote its source (every new fact carries an *anchor*, a short quote from the turn
it comes from) is sent back once, alone, and what is still refused is dropped; a line in the wrong language goes back the same way, and
a link that does not resolve is only flagged and kept. A
**judge** job (`tab-recap eval`) scores sampled runs against the rubric, one line of critique per failure,
and tests whether the facts alone answer six questions (the goal, what finished, what waits on you, what
must not be done, why a decision was made, what is next). `eval --label` and `eval --agree` check the judge
against your own verdicts (Cohen's kappa, 0.6 as the bar; where you overruled it, its next instructions carry your
corrections), and `eval --replay <transcript> [--pipeline one|enumerate|enumerate+gates|full]` rebuilds a ledger from a stored transcript and judges it — coverage
and the read-back are measured on the ledger as it stood after the run, not on what the run added — and, with
`--compare-imported`, sets the last good 1.x recap of each chapter beside it. The input of each run is kept for
`TAB_RECAP_KEEP_INPUT_DAYS` days (default 14) so a fact can be judged against exactly what the writer saw.


## Languages

- **Interface** (column, footer, messages): `en` or `es`, or `auto` to follow your locale.
  `TAB_RECAP_LOCALE`
- **Recap language**: `ui` (same as the interface), `en`, `es`, or any language name such as
  `Português`. Changing it rewrites the recap at once. `TAB_RECAP_RECAP_LANG`

## Settings

Everything lives in a `config.env` file of `KEY=VALUE` lines. Find the folder with:

```bash
herdr plugin config-dir tab-recap
```

Copy [`config.example.env`](config.example.env) there and edit. It is re-read on every
recap, so no restart is needed (except for the keys marked *restart* in the example). Environment
variables win over the file, except for the two language keys, where the file (what the settings modal writes) wins. The ones people change:

| key | default | what it does |
| --- | --- | --- |
| `TAB_RECAP_BACKEND` | `auto` | who writes the recap |
| `TAB_RECAP_WIDTH` | `0.3` | column width as a share of the tab |
| `TAB_RECAP_MIN_TAB_COLS` | `110` | narrower tabs get a bar (*restart*) |
| `TAB_RECAP_AGENTS` | `claude,codex,opencode` | agent kinds that get a column (*restart*) |
| `TAB_RECAP_LOCALE` | `auto` | interface language |
| `TAB_RECAP_RECAP_LANG` | `ui` | recap language |
| `TAB_RECAP_EFFORT` | `medium` | how hard the writer thinks |
| `TAB_RECAP_COMPACT_TARGET` | `focused` | who `compact` acts on: `focused`, `all`, or kinds like `claude,codex` |
| `TAB_RECAP_COMPACT_HINT` | `40` | % of the context window that shows the hint (`off`, or 10–95) |
| `TAB_RECAP_CONTEXT_WINDOW` | *(detected)* | force a context window in tokens |
| `TAB_RECAP_AUTOCOMPACT` | `shadow` | `off`, `shadow` (record only) or `on` (compact at a safe moment) |
| `TAB_RECAP_AUTOCOMPACT_AT` / `_CEILING` | `10` · `80` | the context % from which an idle agent is evaluated (the minimum) and a safe moment compacts, and the % that compacts without asking |
| `TAB_RECAP_AUTOCOMPACT_BY` / `_MODEL` / `_EFFORT` | `recap` · *(writer's)* · `low` | the decider (also `jev`, the TypeSafe API) |
| `TAB_RECAP_AUTOCOMPACT_COVERAGE_BY` | `auto` | the brief check's decider: `auto` (Jev when a key is found, else the decider above), `jev` or `decider` |
| `TAB_RECAP_COMPACT_BY` / `_MODEL` / `_EFFORT` | `recap` · *(writer's)* · `high` | the job that writes what a compacting agent must keep |
| `TAB_RECAP_JUDGE_BY` / `_MODEL` / `_EFFORT` | `recap` · *(writer's)* · `medium` | the job behind `tab-recap eval` |
| `TAB_RECAP_CURATE_BY` / `_MODEL` / `_EFFORT` | `recap` · *(writer's)* · `medium` | the job that tidies the ledger when the expanded view opens |
| `TAB_RECAP_PIPELINE` | `one` | how a run reads its new turns: `one` (a single call), `enumerate`, `enumerate+gates`, or `full` (list the facts of every chunk with a quote, take one second look when the turn was long or the list short, then reconcile with the ledger) |
| `TAB_RECAP_RECONCILE_EVERY` | `8` | turns between two reconciliations of the open facts by the curator |
| `TAB_RECAP_KEEP_INPUT_DAYS` | `14` | days the input of each run is kept for the judge (`0` = never keep) |
| `TAB_RECAP_KEEP_DAYS` | `30` | days a closed tab is kept before the daemon's daily retention pass removes it (`0` = keep everything) |
| `TAB_RECAP_HOOKS` | `on` | the hook listener: Claude Code and Codex call the daemon at each turn's end (*restart*; see [Hooks](#hooks)) |
| `TAB_RECAP_AGENT_TOOLS` | `off` | a Claude Code agent can read its session's recap and propose changes through MCP tools; nothing is registered until `tab-recap mcp install` (*restart*; see [Let the agent read and propose](#let-the-agent-read-and-propose)) |
| `TAB_RECAP_REVIEW_BY` / `_MODEL` / `_EFFORT` | the curator's | the job that judges what the agent proposes through the agent tools (see [Let the agent read and propose](#let-the-agent-read-and-propose)) |
| `TAB_RECAP_TIMING_EVENTS` | `on` | autocompact decisions are also taken when a piece of work finishes, not only on the timer; `off` keeps the timer only (*restart*) |
| `TAB_RECAP_SELF_ROLL` | `on` | after a plugin upgrade the daemon restarts itself on the new code once no autocompact is running; `off` keeps the old code (*restart*; see [Self-roll](docs/REFERENCE.md#self-roll)) |
| `TAB_RECAP_SESSION_SCOPES` | `on` | one recap per agent session, the same open items in every tab that shows it, in the herdr TUI and in herdr-app; `off` (or `TAB_RECAP_SESSION_SHARE=off`) goes back to one recap per tab (*restart*; see [One session, one recap](#one-session-one-recap)) |
| `TAB_RECAP_VIEW_SERVER` | `on` | the column, the bar and the modal draw from the daemon through the relay pane; `off` stops the daemon's view server and the Recap panes show that the daemon is not reachable; there is no in-process column any more (*restart*; see [Where the view draws from](docs/REFERENCE.md#what-the-recap-is)) |

## Troubleshooting

Start with:

```bash
herdr plugin action invoke tab-recap.status
```

It prints whether the daemon runs, which agent writes recaps, and the state and config folders. The
daemon log is `daemon.log` in that state folder (by default
`~/.local/state/herdr/plugins/tab-recap/`).

- **"No recap writer found"**: no agent was found on your `PATH`. Install `claude`, `codex` or
  `opencode`, or set `TAB_RECAP_BACKEND` and `TAB_RECAP_CUSTOM_CMD`.
- **No column appears**: the tab needs an agent of a kind in `TAB_RECAP_AGENTS` (default `claude`,
  `codex` and `opencode`), and the daemon must be on (`tab-recap.start`).
- **A link does not open**: hold **Ctrl** while clicking (herdr's modifier on every platform); your
  terminal must pass the modified click to herdr.
- **A tab's history is gone**: tabs not seen for `TAB_RECAP_KEEP_DAYS` days (30 by default) with no column
  open are removed once a day. Set `TAB_RECAP_KEEP_DAYS=0` to keep everything.
- **Compact did nothing**: the agent was busy or waiting on a dialog — you get a notification naming
  it. Try again when it is idle.
- **The column keeps closing**: if you close it, the daemon reopens it, but at most 3 times in 2
  minutes. After that it leaves you alone for 10 minutes. To turn it off for good, run
  `tab-recap.stop`.
- **Commands start slowly (about 0.13 s or more)**: the plugin is running from its source, not from the compiled binary. Run `bun bin/build.ts` in the
  plugin's folder and look for a build error on stderr; `status` names the binary on its `bun` line once it runs compiled. A binary
  older than the code, a different plugin version or `TAB_RECAP_FROM_SOURCE` in herdr's environment all make `bin/run.ts` use the source.
- **Turn it off**: `herdr plugin action invoke tab-recap.stop` closes every column and stays off
  until you run `tab-recap.start` again. herdr-app keeps its recaps; to turn that side off too, run `tab-recap-desktop stop`.
- **See what runs**: `herdr plugin action invoke tab-recap.status` (or `tab-recap-desktop status`) prints the daemon, one line for
  each of the `terminal` and `desktop` hosts (`connected`, `blind` when that herdr program is not answering, `off`, or `blocked` when
  herdr-app's old store could not be merged and is served on its own), and the newest rollback point.

## Going back

If you must return to the version before the one-daemon release: stop both sides (`tab-recap stop` and `tab-recap-desktop stop`),
run `tab-recap rollback`, reinstall the earlier plugin, then run `tab-recap start`. It puts back the stores as they were when the
upgrade took its rollback point, and prints `restored <store> to v<version> as it was at <time>; everything written after that time
is not in it, it is in <folder>`. Everything written after that time is not in the restored stores; it stays in that folder, and
nothing is deleted. It refuses while a daemon runs. The details are in
[State and rolling back](docs/REFERENCE.md#state-and-rolling-back).

The full reference (all actions, the design) is in
[`tab-recap/docs/REFERENCE.md`](docs/REFERENCE.md).
