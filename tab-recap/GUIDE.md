# Tab Recap: user guide

Tab Recap puts a **recap column** on the right of every herdr tab that has a coding agent. It keeps a **ledger of facts** about
the session. The ledger has the goal, what happens now and what needs you. It has what is done, decisions with their reasons, next steps,
the rules you gave and links. The column shows the open facts in the same eight sections, kept short. A long session keeps its
thread.

A finished fact stays in the story. It is closed with a reason. The [expanded view](#the-expanded-view) shows the whole story. A
coding agent that you choose writes the facts at the end of each turn. Each merge request, commit, branch, file and URL in the facts
is a link. Ctrl-click opens it.

Tab Recap reads transcripts. It never types into an agent on its own. It types in three cases only. You ask for a
[compaction](#compact-an-agent). You ask for a `tab-recap handoff`. You set [autocompact](#autocompact) to `on`.

One [rubric](schema/recap-rubric.md) holds every item. An item is atomic and specific. It is about the work. A decision has its
reason. Plain-code gates refuse an item that fails the rubric before the recap is stored. `tab-recap eval` scores the stored
recaps against the rubric. See [how recaps are checked](docs/REFERENCE.md#how-recaps-are-checked).

<p align="center">
  <img src="docs/screens/column-en.png" alt="The recap column: who is in the tab, then the tab's recap" width="340">
  <img src="docs/screens/column-es.png" alt="The same column in Spanish" width="340">
</p>

A narrow tab, such as a phone, gets a one-row **bar** along the bottom. The bar shows a status dot for each agent and one
headline. Tap it to open the [expanded view](#the-expanded-view).

<p align="center">
  <img src="docs/screens/bar-en.png" alt="The one-row bar" width="460">
</p>

## What is new

- **Agent tools.** A Claude Code agent reads its own notes and proposes to close or add a note. See
  [Let the agent read and propose](#let-the-agent-read-and-propose).
- **A change feed.** At each prompt, the agent reads what changed in its notes. After `/clear` or a resume, it gets its notes
  back. See [What the agent reads at each prompt](#what-the-agent-reads-at-each-prompt).
- **The same in herdr-app.** The agent tools work the same in the herdr terminal UI and in herdr-app.
- **One binary.** The install compiles the plugin. Commands start about three times faster.
- **Owner-only files.** Only you can read the state folder, the database and its backups.

## Requirements

- herdr 0.9.0 or newer, on Linux or macOS.
- Bun 1.4.4 or newer. It runs the TypeScript. There is no Node fallback.
- At least one coding agent on your `PATH`: `claude`, `codex` or `opencode`. Or your own command. See
  [Who writes the recap](#who-writes-the-recap).
- Optional: [`glow`](https://github.com/charmbracelet/glow) gives nicer Markdown.

## Install

```bash
herdr plugin install crisap94/herdr-plugins/tab-recap
herdr plugin action invoke tab-recap.start
```

`start` turns the plugin on. It stays on when herdr restarts. To work from a checkout, use `herdr plugin link ./tab-recap`
instead of `install`.

The install compiles the plugin into one binary, `dist/tab-recap` (about 115 MB). Every command and column then starts about three
times faster. If the compile fails or the binary is out of date, the plugin runs from its source with Bun. It is a little slower
and works the same. The `bun` line of `status` names the path of the binary when the plugin is compiled. To compile again, run
`bun bin/build.ts` in the plugin folder. To run the source in all cases, set `TAB_RECAP_FROM_SOURCE=1` in the environment of the
herdr server.

One daemon serves the herdr terminal UI and herdr-app from one store. herdr-app uses a mod. `start` and `stop` switch the herdr
terminal UI side only. `tab-recap-desktop start` and `stop` switch the herdr-app side. If you stop one side, the daemon keeps
running for the other side. It exits when both sides are off. A session that both programs show gets one recap. Each tab shows
the open tasks of the other tab under its own, read-only. See [how it works](docs/REFERENCE.md#one-session-in-two-tabs).

An AI agent can install everything with the steps in [llms.txt](llms.txt).

## First run

Open a tab with a `claude` or `codex` agent. A narrow column appears on the right. It fills in when the agent finishes its first
turn. You can press `r` in the column to write it now.

Open the settings:

```bash
herdr plugin action invoke tab-recap.configure
```

<p align="center">
  <img src="docs/screens/setup-en.png" alt="The settings modal" width="560">
</p>

Pick the agent, the model and the languages. Press **`t`** to test the choices. The test shows ✓ and the time, or the reason for a
failure. Press **`s`** to save. Press **`q`** to close. A change applies to the next recap.

The plugin binds no keys. To hide and show columns and to compact an agent with a key, add this to
`~/.config/herdr/config.toml`:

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

Use any free keys. `prefix+c` is the key of herdr for a new tab, so do not use it. Then run `herdr server reload-config`. You can
bind `tab-recap.configure` (the settings) and `tab-recap.refresh` (recap this tab now) the same way.

## Everyday use

- **Column** (wide tabs): the recap is always visible. By default it appears for `claude`, `codex` and `opencode` agents.
- **Bar** (tabs narrower than 110 cells, such as a phone): one row along the bottom.
- **Tap** the bar or the column, or press **Enter** in the column, to open the [expanded view](#the-expanded-view) as a modal.
  **`q`** or **Esc** closes it.
- In the column or the modal, **`j`** and **`k`** or the arrow keys scroll. **Space** and **`b`** page down and up. **`g`** and
  **`G`** go to the top and the bottom. **`r`** writes a new recap now. **`c`** compacts the focused agent.
- **Ctrl-click** a reference (`!252`, a commit, a branch, a file, a URL) to open it in your browser.
- A lane that used 40 % of its context shows **`compact? 45% of 1M`**. This is a hint only.
- The plugin writes facts at the end of each turn, when you focus a tab with a stale recap, and when you press `r`.
- One ledger covers one task and all the agents that work on it. A tab whose agents work on unrelated things gets one task for each.

The same views are actions: `tab-recap.show` (the modal), `tab-recap.refresh` (recap this tab now), `tab-recap.column` (hide or show
the column of this tab) and `tab-recap.columns` (all columns). Tab Recap remembers a hidden column when herdr restarts. Recaps
continue to be written.

## One session, one recap

An agent session has one recap. Each tab that shows it, in the herdr terminal UI or in herdr-app, shows the same open items. The
plugin writes them once for each turn, whichever tab ends it. A tab that starts to show a session that another tab already follows
shows those items at once. The recap names the tab that followed the session first.

- **First time.** When the recap of a session opens, it starts from what every tab that showed the session still has open. Each part
  of the conversation counts once. Items that a closed tab put away stay away.
- **A pane moves to a new session** (`/clear`, a fork, a new agent). The open items of the tab move with it. If another tab still
  shows the old session, the items exist in both recaps. You close them separately, as each tab's own copy.
- **Cost.** A session that a large tab summarized carries the items of that tab in every view. Its recap call carries more text.
  One measured session went from about 186 KB to about 298 KB for each call. A smaller one went from about 20 KB to about 71 KB.
- **Going back.** Set `TAB_RECAP_SESSION_SCOPES=off` (or `TAB_RECAP_SESSION_SHARE=off`). Then run `tab-recap stop` and start. You
  get one recap for each tab again. The rows that the plugin wrote stay. They come back when you set the key to `on`.

## What the recap is

The recap is a ledger of **facts**. Each fact is one line of 16 words at most. It is in one of eight sections: goal, now, needs
you, done, decisions, next, links and rules. A fact has a time: when it first appeared and when it last got a check. A **decision**
always has its reason.

At the end of a turn, the writer sees the facts that are still open and the new part of the transcript of each agent. It answers
with operations. It adds what is new. It updates what changed. It closes what finished, was wrong, was replaced or was answered.
It does not write the whole recap again. A closed fact keeps its reason and its time.

- **The column and the bar** show the open facts. They show the newest of each section, with these caps: now 3, needs 3, done 5,
  decisions 3, next 5, links 6, rules 5. The caps decide what is drawn. Nothing is lost.
- **The expanded view** shows all of it.
- An upgrade from 1.x keeps your data. The plugin imports the lines of your old recaps as facts. The column shows what it showed
  before.

## The expanded view

The column is a short summary. The **expanded view** shows everything that happened. Open it with Enter, a tap on the bar or the
column, or `tab-recap.show`. It makes no model call and it does not wait. It draws the same facts in another way.

- **Goal, Now and Needs you.** Each question says how long it waited (`waiting 25 min`). The oldest is first.
- **Timeline.** It shows what got done and what was closed, newest first, with the time of each. A date line marks a new day. A fact
  that closed without being done shows why (`closed: wrong`). A gray line marks a break of the session. It is
  `── compacted 800k → 14k · 16 s ──`, with the tokens and the time that the records of the agent give. It is `── compacted ──` when
  the records give none. The plugin never guesses. The line `── new session ──` marks a new conversation in the same pane.
- **Decisions** with their why on the next line. Then **Next**, **Rules** and **Links**.
- **Session.** The plugin computes it from the store. No model writes it. It shows when the tab started and for how long, the turns
  by cause, the compactions with their tokens (`800k → 14k`) and the **chapters** (`compactions 2 (800k → 14k · 39k → 3k) ·
  chapters 3`). It shows the share of the context window of each agent, the repository and branch, and the files edited most. A
  line with unknown data is left out.

From 140 cells wide, the view has two columns: the story on the left and the reference on the right. They scroll together. A
narrower view has one column in that order. The keys are the keys of the modal: `j` and `k`, Space and `b`, `g` and `G`, `r`, `c`,
`s`, `q`.

<p align="center">
  <img src="docs/screens/expanded-en.png" alt="The expanded view: goal, now, what needs you, the timeline with its breaks, decisions with their reasons and the session facts" width="760">
</p>

A **curator** also runs when the view opens and the facts changed since its last run. It runs at most once in five minutes for each
task. It closes leftover near-duplicates as *merged* into the fact that says it better. It writes a short "session so far"
paragraph of 120 words at most, and the view shows it at the top. The view never waits for the curator. It shows the last paragraph
and `updating…`. It draws again when the new paragraph is stored. The curator is a job in the **Models** group of the settings
(`TAB_RECAP_CURATE_BY`, `_MODEL` and `_EFFORT`). By default it uses the harness of the recap writer at medium effort. `off` turns it
off.

The curator also **reconciles** the open facts with the newest turns. It does this every `TAB_RECAP_RECONCILE_EVERY` turns
(default 8), after a compaction, and when the view opens after new turns. It can update a fact. It can close a fact as done, wrong,
superseded or, for a question that waits on you, answered. It can merge duplicates. It never adds a fact. It needs a quote of the
turns that shows the change. A summary that leaves a fact out never closes it.

## Clickable links

References in the recap are real links (OSC 8 hyperlinks). herdr opens them on Ctrl-click, also when a link wraps. They keep their
short text:

| the recap says | opens |
| --- | --- |
| a full URL | that URL |
| `!252` or `#12` | the merge request (GitLab) or the pull request (GitHub) |
| a commit like `ca9a099` | the commit |
| `` `feat/cart` `` | the branch |
| `` `src/cart.ts` `` | the file on the current branch of the agent |

The web address comes from the `origin` remote of the repository. An SSH remote becomes https. The plugin never stores or shows a
token in the remote. github.com gets GitHub paths. Any other host gets GitLab paths. When the agents of one task work in different
repositories, only full URLs are links.

## Compact an agent

A long session gets compacted, and the own summary of the agent decides what stays. Tab Recap can steer it. Press
**`prefix+shift+c`** (your binding), or **`c`** in the column, or run `tab-recap.compact`.

1. A small popup asks for an **optional note** of 280 characters at most. Write what must stay. Enter with no text skips it. Esc
   cancels.
2. The plugin refreshes the recap. If the **focused agent** is idle, it gets a message in your own words. The agent never learns that
   a recap or a plugin exists. The message asks it to keep a list of things, in this order. The list is your note, the goal, decisions and why, questions that
   wait for you, unfinished work, next steps, rules you gave, and exact references.
3. **Claude** runs `/compact` with that guidance. **Codex** and **opencode** run their own `/compact`. Then they get one short
   message: "here is where we stand, reply ok".

While the compaction runs, a stage replaces the `compact?` hint. It shows in the header of the agent in the column and in the
headline of the phone bar. The stages are `✎ writing what to keep… (codex · gpt-6-luna · high) 0:08`, then `◐ compacting… 0:12`, then
(Codex and opencode) `◐ telling it where things stand…`. The end is `✓ compacted 39.5k → 3.1k · 16 s`. The end can also be
`✓ compacted … · template` (the brief could not be written, so the plugin sent the template), `✗ not compacted: …`,
`? not confirmed — check it` or `– not compacted: working`. The tokens and the time come from the records of the agent. The plugin
leaves out a number that the records do not give. The result stays until the next turn of the agent. The plugin keeps a word such as
"tab" or "recap" out of the message only when the conversation of the agent never uses it.

The plugin writes the brief from the whole ledger of the agent: every fact, open and closed, with its reason and its times. It does
not use the latest recap alone. A fact that finished before the last compaction of the agent (or before a new conversation began in
its pane) is marked **settled**. The brief names it in one line. The new summary of the agent does not open it again.

The plugin never types into a working or blocked agent. It skips the agent and tells you. A lane whose context passes 40 % of its
window shows `compact? 45% of 1M`. The plugin reads the window from the agent when the agent says it (Codex). Else it reads the local model
catalogue of opencode, or a small table for Claude. What the plugin sees adjusts the window. `TAB_RECAP_COMPACT_TARGET`,
`TAB_RECAP_COMPACT_HINT` and `TAB_RECAP_CONTEXT_WINDOW` change who is compacted, the hint threshold and the window.

After a compaction, a Claude agent gets its newest notes back through its `SessionStart` hook. The text fits 9 000 bytes. The
[reference](docs/REFERENCE.md#compaction) has the details.

## Autocompact

Tab Recap can compact an agent by itself, at a moment when nothing is half done. It does this **only if you say so**. The default,
`TAB_RECAP_AUTOCOMPACT=shadow`, records and logs every decision and never types. Read the decisions with `tab-recap autocompact`. It
shows the newest twenty, with the cost of the last day. Then set `on`, or use the Autocompact rows of the settings modal.

The plugin evaluates an agent in this case: the agent is idle, and its context is past `TAB_RECAP_AUTOCOMPACT_AT` (10 %). It has
no background work. No compaction is under way. A small **decider** then answers a few yes/no questions about the last turns. Did the reply
finish the request? Is the agent about to continue? Does it wait for you to choose? Would the next steps need exact output that only
the last turns hold? Only a safe moment compacts. At `TAB_RECAP_AUTOCOMPACT_CEILING` (80 %) the plugin compacts without a question.
The plugin first checks the brief against your goal, open questions, decisions (with their reasons) and rules. If the brief loses
one, the plugin writes it again once. If it loses one again, the plugin does not use it. By default, only Claude agents compact. The
plugin also decides when a piece of work finishes, not only on the timer. Set `TAB_RECAP_TIMING_EVENTS=off` to keep the timer only.

The decider is the harness of the recap writer at low effort. It can also be the TypeSafe `jev` API (`TAB_RECAP_AUTOCOMPACT_BY=jev`).
With `jev`, these go to that service: the last prompt and reply, the recent turns, the goal and the open work. When the brief is
checked, the brief and its facts go there too. The check of the brief has its own decider, `TAB_RECAP_AUTOCOMPACT_COVERAGE_BY`. The
values are `auto`, `jev` and `decider`. The default `auto` sends the brief and its facts to the remote Jev service as soon as the
plugin finds a TypeSafe key. This happens whatever `TAB_RECAP_AUTOCOMPACT_BY` says. To keep the check on your own harness, set
`decider`. The plugin reads the key from `TAB_RECAP_JEV_KEY`, else `TYPESAFE_API_KEY`, else `~/.config/typesafe-api-key`. It never
logs or shows the key. A decision costs a fraction of a cent. The details and every key are in
[the reference](docs/REFERENCE.md#autocompact).

## Lanes on other machines

You can add another machine to herdr-core with `hc machine`. The herdr-app view then lists the agents of that machine too. Their ids
start with the machine name, for example `build-box/t22`.

Each machine runs its own tab-recap, with its own daemon, hooks and agent tools. Install and start Tab Recap on every machine that
runs agents. The daemon of that machine writes the recap of its agents.

The tab-recap on your laptop only reads that recap. It does not write a recap for the remote agent. It does not read the transcript
or the screen of the remote agent. It does not compact the agent, hand it off or type into it. The herdr-app view shows the remote
recap with a small tag that has the machine name on the lane.

- **A tab with only remote agents** shows the recap of the remote daemon as it is.
- **A tab with local and remote agents** shows the local tasks first. The remote tasks follow, and their ids start with the machine name.
- **A machine that does not answer.** The view keeps the last recap and adds one warning. The warning names the machine and says how old the data is.

The laptop reads the recap about once a minute, and at once when the status of a remote agent changes.

The remote daemon must write its files to the default folder. If it uses another folder, set `TAB_RECAP_REMOTE_GUI_DIR` on the laptop.
The value is a path relative to the home of the remote machine. The default is `.local/state/herdr/plugins/tab-recap/desktop/gui`. See
[Lanes on other machines](docs/REFERENCE.md#lanes-on-other-machines) in the reference.

## Hooks

Claude Code and Codex can call Tab Recap. They call it at the end of each turn (`Stop`), when a session starts (`SessionStart`) and
before a compaction (`PreCompact`). Claude Code also calls it at each prompt (`UserPromptSubmit`). The daemon then writes the recap of
the tab once for each turn, at the end of the turn. The listener is on by default (`TAB_RECAP_HOOKS=on`). The plugin writes nothing
into the settings of your agents until you run the install yourself, once for each harness:

```bash
tab-recap hooks install               # both harnesses
tab-recap hooks install --harness claude
```

`tab-recap hooks uninstall` removes the entries. The install writes `~/.claude/settings.json` and `~/.codex/hooks.json`. Codex asks
you to trust the new hooks on its `/hooks` screen before it runs them. The daemon reads `TAB_RECAP_HOOKS` when it starts, so restart
the daemon after you change the key. The daemon gives no recap and makes no engine call for a session that it does not follow. If
the daemon is down, the hook does nothing. The agent continues as if Tab Recap did not exist.

`tab-recap` is the name of the command in this guide. In an installed plugin, run it as `bun bin/tab-recap.ts` in the plugin
folder. On Linux, the plugin folder of an installed plugin is
`~/.config/herdr/plugins/github-installations/tab-recap-<id>/<n>/checkout/tab-recap`. In a linked checkout, it is the `tab-recap/`
folder of the checkout.

## Let the agent read and propose

A Claude Code agent in a lane can read the recap of its own session. It can propose changes to it: close a fact that is done, or add
a fact that it holds. It uses five MCP tools: `recap_open`, `recap_search`, `recap_propose_close`, `recap_propose_add` and
`recap_proposals`. The agent only proposes. The plugin judges each proposal with a model and applies the accepted ones. A rejected
proposal returns to the agent with its reason. The feature is off by default.

<p align="center">
  <img src="docs/screens/agent-tools-flow.svg" alt="Claude Code calls the MCP relay. The relay calls the hooks socket of the daemon. The daemon sends proposals to the proposal review. Accepted proposals go to the ledger, which feeds the column and the next prompt." width="760">
</p>

### Switch it on

1. Set `TAB_RECAP_AGENT_TOOLS=on` in `config.env`. Restart the daemon.
2. Run `tab-recap hooks install --harness claude`. The hooks give the daemon the end of each turn and the change feed.
3. Run `tab-recap mcp install`. It writes the relay script `agent-mcp.mjs` into the state folder. It registers the script with
   `claude mcp add -s user tab-recap -- bun <state folder>/agent-mcp.mjs`.
4. Start a new Claude Code session. A session that was open before step 3 does not get the tools. `/reload-plugins` and
   `/reload-skills` do not start a user-scope MCP server, so quit that session and start it again. `claude --continue` keeps the
   conversation.
5. Run `claude mcp list`. It shows `tab-recap … ✔ Connected`.
6. In a lane, ask the agent to call `recap_open`. The answer lists the open notes. A new session can have none. The answer is then
   "tab-recap has no open notes for this conversation yet." Wait for one turn and ask again.
7. Optional: append [`docs/claude-md-section.md`](docs/claude-md-section.md) to `~/.claude/CLAUDE.md`, or to the `CLAUDE.md` of one
   repository. With it, each agent reads the notes at the start of a session and after a compaction, a `/clear` or a resume. It
   proposes changes while the evidence is in the recent turns, and a subagent does not propose. The section does nothing in a session
   without the tools. To remove it, remove the section `## Working memory: tab-recap`.

`tab-recap mcp uninstall` removes the registration and the script. It works when the key is `off` also. To fix a registration
that points to another path, run `tab-recap mcp install` again.

The agent tools work the same in the herdr terminal UI and in herdr-app. The tools have no argument that names a session, a tab or a
pane. The relay sends the Claude Code session id. The daemon takes the Claude Code lane whose current session is that id. If no lane
has it, the daemon takes the lane whose pane held that session just before a `/clear`. The pane id is only a fallback for a caller
that sends no session id.

### Skills

The MCP server of tab-recap also serves four skills. Claude Code shows them as `/tab-recap:<name>`. Start a new Claude Code session after
step 3. Then type `/skills` in Claude Code. The list shows the four skills of `tab-recap`.

| Command | When to use it | What happens |
| --- | --- | --- |
| `/tab-recap:checkpoint` | Before `/clear`, `/compact` or a break. | The agent reads the notes and compares them with the recent turns. It proposes closes for finished work and adds for missing decisions and next steps. Then it lists each answer: accepted, rejected (with the reason) or asked (a question for you). |
| `/tab-recap:catch-up` | When you come back and want to know where the work stands. | The agent reads the notes and tells the goal, what it does now, what waits for you and the next step. It proposes nothing. |
| `/tab-recap:working-memory` | Claude uses it. You can also type it. | The rules: when to read the notes, how to propose, what each answer means. |
| `/tab-recap:troubleshoot` | When a tool answers with a refusal. | The meaning of each refusal text and the fix. |

Skills from MCP servers are a public beta. They need Claude Code 2.1.331 or newer. They do not work in `claude -p`. The daemon serves the
skills to every Claude Code session that connects while `TAB_RECAP_AGENT_TOOLS` is `on`. If the list is empty, check the key, restart the daemon and restart Claude Code. The text of a
skill carries the limits and the setting names of the installed version. The daemon renews the relay script at start, so an upgrade
needs no new `tab-recap mcp install`.

### What the agent sees

The agent names a note by its short id. This is `#` and six or more hex characters. The notes that the agent gets back after a
compaction carry the short ids. The agent reads the notes that are open and the notes that closed in the last two hours.

<p align="center">
  <img src="docs/screens/agent-open-en.png" alt="The answer of recap_open: the open notes of the session, each with a short id" width="560">
</p>

### How a proposal is judged

A proposal goes to a review job (`TAB_RECAP_REVIEW_BY`, `_MODEL` and `_EFFORT`, by default the job of the curator). The job judges
it against the facts of the session and the last turns. It answers `accepted`, `rejected` or `asked`, with a reason. The agent waits
up to 45 seconds for the answer. `recap_proposals` lists a later answer. After `rejected` or `asked`, the agent can propose again
with `reply_to`.

<p align="center">
  <img src="docs/screens/agent-propose-en.png" alt="A proposal to close a note, its verdict and the list of proposals" width="560">
</p>

The limits are:

- At most five proposals are pending for each session.
- At most 20 proposals are reviewed for each session in one hour.
- At most three rounds follow one proposal, counted over the whole chain.
- An argument has 1 200 characters at most.
- An answer of a tool has 9 000 bytes at most.
- A proposal never changes the goal or the rules.
- With `TAB_RECAP_REVIEW_BY=off`, the agent learns that the review is off, and every proposal is refused.

The agent has its own Bash and Read tools. They can still read the state folder. Add deny rules for the folder to
`~/.claude/settings.json`. The [reference](docs/REFERENCE.md#agent-recap-tools) has the rules.

## What the agent reads at each prompt

With `TAB_RECAP_HOOKS_FEED` on (it is on when `TAB_RECAP_AGENT_TOOLS` is `on`), the daemon tells a Claude Code agent what changed in
its notes since its last prompt. The text has 1 500 bytes at most. It lists the verdicts of the proposals of the agent. It lists the facts
that the writer or you closed. It lists the open facts that the writer added or changed. It has no text when nothing changed.

<p align="center">
  <img src="docs/screens/agent-feed-en.png" alt="The change feed at the next prompt: the verdict of a proposal, a note that closed and a note that opened" width="560">
</p>

At the first prompt after `/clear` or a resume, the agent gets its notes back instead. If the session is new, the agent gets the
notes of the session that the pane held before. The text fits 9 000 bytes. `TAB_RECAP_HOOKS_RESTORE=off` leaves it out. It needs
`tab-recap hooks install` to have written the `UserPromptSubmit` entry. See [The change feed](docs/REFERENCE.md#the-change-feed).

## Chapters and how long things are kept

A session breaks in two cases. An agent compacts its context (the `compact_boundary` of Claude, the `compacted` row of Codex, the
compaction answer of opencode). Or a new conversation starts in the same pane. The plugin records each **boundary** from the records of the
agent, with the time of the record. A compaction that you asked for through the plugin is marked *manual* and linked to its record.
The others are *auto*. A boundary closes the current **chapter** and starts the next one.

The daemon removes a tab in its daily retention pass when two things are true. You did not see the tab for `TAB_RECAP_KEEP_DAYS`
days (default 30, and `0` keeps everything). The tab has no open column. The pass removes the facts, runs, chapters and compaction
records of the tab with it. It never touches a tab that you saw within that period.

## Who writes the recap

By default (`auto`), the first agent on your `PATH` writes the recap. The order is `claude`, `codex`, `opencode`. To choose, use the
settings modal (`tab-recap.configure`). From a checkout, you can run:

```bash
bun bin/tab-recap.ts backend codex gpt-6-luna   # an agent and, optionally, a model
bun bin/tab-recap.ts backend auto               # back to the default
```

Each agent remembers its own model. Leave the model empty for the default of the agent. `opencode` needs `provider/model`. The
writer runs at **medium effort** by default. `TAB_RECAP_EFFORT` takes `low`, `medium`, `high` or `default` (the agent decides).
Measurements show that `low` records choices as open questions, not as decisions. Codex runs without the agent features that a recap
never needs.

The writer receives one XML document (version 2) for each run. The document has the agents of the tab with their repository and
branch. It has the **ledger**: the open facts of each task and the facts closed in the last two hours, each with an id. It has the
own summaries of the agents. It has each new prompt, reply and tool call, with its time. The file
[`schema/recap-input.dtd`](schema/recap-input.dtd) defines it. The writer answers with **operations** on the ledger (`add`, `update`
and `close`). It does not answer with a whole new recap. See [How the recap is kept](docs/REFERENCE.md#how-the-recap-is-kept).

**Your own command.** Set `TAB_RECAP_BACKEND=custom`. Set `TAB_RECAP_CUSTOM_CMD` to a command line with no shell. The command reads
the prompt (the document, then the instructions) on stdin. It prints the JSON answer on stdout:

```json
{"ops": [
  {"op": "add", "section": "decisions", "text": "Keep SQLite", "why": "it needs no server", "ref": null, "at": "16:41", "agent": "a1"},
  {"op": "update", "id": "f12", "text": "Canary at 10% of traffic", "why": null},
  {"op": "close", "id": "f3", "why": "done"}
]}
```

`close` takes `done`, `wrong`, `superseded` or `answered`. `id` is the `f…` of a `<fact>` in the `<ledger>` (`f1`, `f2` and so on).
`{"ops": []}` means that nothing changed.

> **Breaking change in 2.0 for custom commands.** Before 2.0, a custom command received the previous recap and answered the whole
> recap as JSON. It now receives the version 2 document and **must answer operations**. The plugin refuses a command that still
> answers the old recap JSON (`{"goal": …}`). The run fails with `custom writer must answer operations (see README)` in the daemon
> log, and nothing is stored. There is no compatibility mode, because the old JSON has no ids to operate on. The built-in harnesses
> are not affected.

## How recaps are checked

Quality is measured. A **rubric** ([`schema/recap-rubric.md`](schema/recap-rubric.md)) lists yes/no checks for every fact. A fact
must be one thing. It must be understood on its own, specific, supported by what the writer saw, about the work and not the
agent, new, and still true. The rubric also has checks for every section: a decision has its reason, a link resolves, and a *needs* is something
that you can answer.

The writer gets exactly what the rubric says. Plain-code **gates** enforce the mechanical parts on every answer, with no model call.
The gates send a fact back once, alone, in these cases:

- The fact is about the agent and not the work.
- A decision has no reason.
- The fact duplicates a fact in the ledger.
- The fact does not quote its source. Every new fact carries an *anchor*, a short quote from the turn that it comes from.
- A line is in the wrong language.

The plugin drops what the gates still refuse after that. It only flags a link that does not resolve, and keeps it.

A **judge** job (`tab-recap eval`) scores sampled runs against the rubric, with one line of critique for each failure. It tests
whether the facts alone answer six questions. The questions are: the goal, what finished, what waits on you, what must not be
done, why a decision was made, and what is next. `eval --label` and `eval --agree` check the judge against your own verdicts. They use Cohen's kappa. The bar is 0.6. Where you overruled the judge, its next instructions carry your corrections. `eval --replay <transcript>
[--pipeline one|enumerate|enumerate+gates|full]` rebuilds a ledger from a stored transcript and judges it. It measures coverage and
the read-back on the ledger as it stood after the run, not on what the run added. With `--compare-imported`, it puts the last good
1.x recap of each chapter beside the new one. The plugin keeps the input of each run for `TAB_RECAP_KEEP_INPUT_DAYS` days (default
14), so a fact can be judged against exactly what the writer saw.

## Languages

- **Interface** (column, footer, messages): `en` or `es`, or `auto` to follow your locale. The key is `TAB_RECAP_LOCALE`.
- **Recap language**: `ui` (the same as the interface), `en`, `es`, or any language name such as `Português`. A change rewrites the
  recap at once. The key is `TAB_RECAP_RECAP_LANG`.

## Settings

All settings are `KEY=VALUE` lines in a `config.env` file. Find the folder with:

```bash
herdr plugin config-dir tab-recap
```

Copy [`config.example.env`](config.example.env) there and edit it. The plugin reads it again on every recap, so you do not need a
restart. The exception is a key marked *restart* in the example. Environment variables win over the file. The exception is the two
language keys: the file wins, because the settings modal writes it. These are the keys that people change:

| key | default | what it does |
| --- | --- | --- |
| `TAB_RECAP_BACKEND` | `auto` | who writes the recap |
| `TAB_RECAP_WIDTH` | `0.3` | the width of the column as a share of the tab |
| `TAB_RECAP_MIN_TAB_COLS` | `110` | narrower tabs get a bar (*restart*) |
| `TAB_RECAP_AGENTS` | `claude,codex,opencode` | agent kinds that get a column (*restart*) |
| `TAB_RECAP_LOCALE` | `auto` | the interface language |
| `TAB_RECAP_RECAP_LANG` | `ui` | the recap language |
| `TAB_RECAP_EFFORT` | `medium` | how hard the writer thinks |
| `TAB_RECAP_COMPACT_TARGET` | `focused` | who `compact` acts on: `focused`, `all`, or kinds such as `claude,codex` |
| `TAB_RECAP_COMPACT_HINT` | `40` | the % of the context window that shows the hint (`off`, or 10 to 95) |
| `TAB_RECAP_CONTEXT_WINDOW` | *(detected)* | forces a context window in tokens |
| `TAB_RECAP_AUTOCOMPACT` | `shadow` | `off`, `shadow` (record only) or `on` (compact at a safe moment) |
| `TAB_RECAP_AUTOCOMPACT_AT`, `_CEILING` | `10` and `80` | the context % from which an idle agent is evaluated, and the % that compacts without a question |
| `TAB_RECAP_AUTOCOMPACT_BY`, `_MODEL`, `_EFFORT` | `recap`, *(writer's)*, `low` | the decider (also `jev`, the TypeSafe API) |
| `TAB_RECAP_AUTOCOMPACT_COVERAGE_BY` | `auto` | the decider of the brief check: `auto` (Jev when a key is found, else the decider above), `jev` or `decider` |
| `TAB_RECAP_COMPACT_BY`, `_MODEL`, `_EFFORT` | `recap`, *(writer's)*, `high` | the job that writes what a compacting agent must keep |
| `TAB_RECAP_JUDGE_BY`, `_MODEL`, `_EFFORT` | `recap`, *(writer's)*, `medium` | the job behind `tab-recap eval` |
| `TAB_RECAP_CURATE_BY`, `_MODEL`, `_EFFORT` | `recap`, *(writer's)*, `medium` | the job that tidies the ledger when the expanded view opens |
| `TAB_RECAP_PIPELINE` | `one` | how a run reads its new turns: `one` (one call), `enumerate`, `enumerate+gates` or `full` |
| `TAB_RECAP_RECONCILE_EVERY` | `8` | the turns between two reconciliations of the open facts by the curator |
| `TAB_RECAP_KEEP_INPUT_DAYS` | `14` | the days that the input of each run stays for the judge (`0` never keeps it) |
| `TAB_RECAP_KEEP_DAYS` | `30` | the days that a closed tab stays before the daily retention pass removes it (`0` keeps everything) |
| `TAB_RECAP_HOOKS` | `on` | the hook listener (*restart*, see [Hooks](#hooks)) |
| `TAB_RECAP_HOOKS_RESTORE` | `on` | the restore text after a compaction reaches the agent through its `SessionStart` hook |
| `TAB_RECAP_AGENT_TOOLS` | `off` | the agent tools. Nothing is registered until `tab-recap mcp install` (*restart*, see [Let the agent read and propose](#let-the-agent-read-and-propose)) |
| `TAB_RECAP_REVIEW_BY`, `_MODEL`, `_EFFORT` | the curator's | the job that judges what the agent proposes |
| `TAB_RECAP_HOOKS_FEED` | `on` when `TAB_RECAP_AGENT_TOOLS` is `on`, else `off` | the change feed at each Claude prompt (see [What the agent reads at each prompt](#what-the-agent-reads-at-each-prompt)) |
| `TAB_RECAP_TIMING_EVENTS` | `on` | autocompact also decides when a piece of work finishes. `off` keeps the timer only (*restart*) |
| `TAB_RECAP_SELF_ROLL` | `on` | after a plugin upgrade, the daemon restarts itself on the new code when no autocompact runs. `off` keeps the old code (*restart*, see [Self-roll](docs/REFERENCE.md#self-roll)) |
| `TAB_RECAP_SESSION_SCOPES` | `on` | one recap for each agent session, the same in every tab that shows it. `off`, or `TAB_RECAP_SESSION_SHARE=off`, goes back to one recap for each tab (*restart*, see [One session, one recap](#one-session-one-recap)) |
| `TAB_RECAP_VIEW_SERVER` | `on` | the column, the bar and the modal draw from the daemon through the relay pane. `off` stops the view server. The Recap panes then show that the daemon is not reachable (*restart*, see [Where the view draws from](docs/REFERENCE.md#what-the-recap-is)) |

## Troubleshooting

Start with:

```bash
herdr plugin action invoke tab-recap.status
```

With herdr-app only, run `tab-recap-desktop status`. The first command needs a running herdr server and returns
`server_not_running` without one.

It prints whether the daemon runs, which agent writes the recaps, and the state and config folders. The daemon log is `daemon.log`
in the state folder (by default `~/.local/state/herdr/plugins/tab-recap/`).

- **"No recap writer found"**: no agent is on your `PATH`. Install `claude`, `codex` or `opencode`, or set `TAB_RECAP_BACKEND` and
  `TAB_RECAP_CUSTOM_CMD`.
- **No column appears**: the tab needs an agent of a kind in `TAB_RECAP_AGENTS` (default `claude`, `codex` and `opencode`). The
  daemon must be on (`tab-recap.start`).
- **A link does not open**: hold **Ctrl** while you click (the modifier of herdr on every platform). Your terminal must pass the
  modified click to herdr.
- **The history of a tab is gone**: the daily pass removes a tab that has no open column. You did not see the tab for
  `TAB_RECAP_KEEP_DAYS` days (30 by default). Set `TAB_RECAP_KEEP_DAYS=0` to keep everything.
- **Compact did nothing**: the agent was busy or it waited on a dialog. You get a notification that names it. Try again when the
  agent is idle.
- **The column keeps closing**: if you close it, the daemon opens it again, at most 3 times in 2 minutes. Then it leaves you alone
  for 10 minutes. To turn it off for good, run `tab-recap.stop`.
- **Commands start slowly (about 0.13 s or more)**: the plugin runs from its source, not from the compiled binary. Run
  `bun bin/build.ts` in the plugin folder and look for a build error on stderr. Once the plugin runs compiled, `status` names the
  binary on its `bun` line. `bin/run.ts` uses the source in three cases. The binary is older than the code. The plugin version is
  different. Or `TAB_RECAP_FROM_SOURCE` is set in the environment of herdr.
- **`claude mcp list` does not show `tab-recap`, or shows a failure**: run `tab-recap mcp install` again. Check that the key
  `TAB_RECAP_AGENT_TOOLS` is `on` and that you restarted the daemon. Check that `bun` is on the `PATH` of Claude Code.
- **A tool answers that tab-recap is not reachable**: the daemon is off, or the key is `off`. Run `tab-recap.start`.
- **A tool answers that tab-recap follows no Claude Code lane**: the agent does not run in a tab with a column. Or it started
  inside another agent. Start Claude Code in a herdr tab.
- **Turn it off**: `herdr plugin action invoke tab-recap.stop` closes every column and stays off until you run `tab-recap.start`.
  herdr-app keeps its recaps. To turn that side off too, run `tab-recap-desktop stop`.
- **See what runs**: run `herdr plugin action invoke tab-recap.status` or `tab-recap-desktop status`. It prints the daemon and one
  line for each of the `terminal` and `desktop` hosts. A host is `connected`, `blind`, `off` or `blocked`. `blind` means that the herdr program does not answer. `blocked` means that the
  old store of herdr-app could not be merged, so the daemon serves it on its own. It also prints the newest rollback
  point.

## Going back

To return to the version before the one-daemon release, stop both sides (`tab-recap stop` and `tab-recap-desktop stop`). Run
`tab-recap rollback`. Install the earlier plugin again. Then run `tab-recap start`. The command puts back the stores as they were when
the upgrade took its rollback point. It prints `restored <store> to v<version> as it was at <time>; everything written after that time
is not in it, it is in <folder>`. The restored stores do not have what the plugin wrote after that time. It stays in that folder. The plugin removes nothing. The command refuses to run while a daemon runs. The details are in
[State and rolling back](docs/REFERENCE.md#state-and-rolling-back).

The full reference (all actions, the design) is in [`docs/REFERENCE.md`](docs/REFERENCE.md).
