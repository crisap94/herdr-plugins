# Tab Recap

[![ci](https://github.com/crisap94/herdr-plugins/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/crisap94/herdr-plugins/actions/workflows/ci.yml)

Tab Recap puts a recap column beside every [herdr](https://github.com/ogulcancelik/herdr) tab that has a coding agent. The
column shows the goal, what happens now and what needs you. A ledger of facts keeps the thread of a long session.

<p align="center">
  <img src="docs/screens/column-en.png" alt="The recap column: who is in the tab, then the goal, now, needs you, done, next and links" width="340">
</p>

- **A column for each tab.** A tab with an agent of a kind in `TAB_RECAP_AGENTS` gets a column.
- **A bar on a narrow tab.** A tab narrower than `TAB_RECAP_MIN_TAB_COLS` columns gets a one-row bar.
- **A ledger of facts.** Each fact has a time. A decision has its reason. A finished fact stays in the story with a reason.
- **Your agent writes it.** `claude`, `codex` or `opencode` writes the recap. You can also use your own command.
- **One daemon for both herdr programs.** The herdr terminal UI and herdr-app share one store. A session that both show gets one recap.
- **Clickable references.** Merge requests, pull requests, issues, commits, branches and files open on Ctrl-click.
- **Your agent can use its own recap.** A Claude Code agent reads its notes and proposes changes. See [Agent tools](#agent-tools).

## Contents

- [What is new](#what-is-new)
- [Requirements](#requirements)
- [Install](#install)
- [First use](#first-use)
- [Agent tools](#agent-tools)
- [Commands and keys](#commands-and-keys)
- [Configuration](#configuration)
- [Documentation](#documentation)
- [Troubleshooting](#troubleshooting)
- [Support](#support)
- [Contributing](#contributing)
- [Security](#security)
- [License](#license)

## What is new

- **Agent tools (3.17).** A Claude Code agent reads the open notes of its own session and proposes to close or add a note.
  tab-recap judges each proposal with a review model. The agent never writes the ledger.
- **A change feed (3.18).** At each prompt, the agent reads what changed in its notes since the last prompt. After `/clear` or a
  resume, it gets its notes back.
- **Restore after a compaction (3.16).** After a compaction, the agent gets its newest notes back whole. The text fits 9 000 bytes.
- **The same in herdr-app (3.18.1).** The daemon finds the Claude Code lane from the session id. It works the same in the herdr
  terminal UI and in herdr-app.
- **Faster start (3.16).** The install compiles the plugin into one binary. A command starts about three times faster.
- **Safer files.** The state folder is owner-only (0700). The database, its write-ahead files and its backups are 0600.
- **Checked settings (3.16).** The settings offer fixed choices and refuse a typing error before they save it.

The [changelog](../CHANGELOG.md) lists every change.

## Requirements

- herdr 0.9.0 or newer.
- Bun 1.4.4 or newer on the PATH of the herdr server. The install uses it to install the dependencies and to compile the plugin.
  If the compiled file is missing or stale, the plugin runs from its source with Bun. The
  [platform notes](docs/REFERENCE.md#platform-notes) show how to fix a missing PATH.
- Linux or macOS.
- At least one agent on the PATH: `claude`, `codex` or `opencode`. Or set your own command in `TAB_RECAP_CUSTOM_CMD`.

## Install

```bash
herdr plugin install crisap94/herdr-plugins/tab-recap   # from a checkout: herdr plugin link ./tab-recap
herdr plugin action invoke tab-recap.start               # turn the daemon on
```

The install runs two `[[build]]` steps of `herdr-plugin.toml`. The first is `bun install --frozen-lockfile --production`. The
second is `bun bin/build.ts --soft`, which compiles the plugin into one binary, `dist/tab-recap` (about 115 MB). If the compile
fails, `bin/run.ts` runs the source in the same Bun. Nothing breaks. The start is only slower. Bun is the only runtime.

An AI agent that must install and check everything can follow [llms.txt](llms.txt). It has one step at a time, with a check after
each step.

To turn the herdr terminal UI side off, run `herdr plugin action invoke tab-recap.stop`. It closes every column. herdr-app keeps its
recaps. To remove the plugin, run `herdr plugin uninstall tab-recap`.

## First use

Open a tab with a `claude` or `codex` agent. A column appears beside it. The recap fills in when the agent ends a turn. Press
`r` in the column to write it now.

Check the plugin at any time:

```bash
herdr plugin action invoke tab-recap.status
```

It prints one line for each item:

```text
version     <plugin version>
bun         <path to bun> <bun version>
keys        <key> → tab-recap.<action>, …
daemon      pid <pid> v<daemon version>
terminal    connected | blind | off
desktop     connected | blind | off | blocked
backend     <agent>/<model>
extensions  stored-notes
state       <state folder>
config      <config.env path>
rollback    <newest rollback point> — tab-recap rollback | none
```

The state folder is `~/.local/state/herdr/plugins/tab-recap/` by default. The log of the daemon is `daemon.log` in it. The
[guide](GUIDE.md) shows everyday use.

<p align="center">
  <img src="docs/screens/expanded-en.png" alt="The expanded view: goal, now, what needs you, the timeline with its breaks, decisions with their reasons and the session facts" width="760">
</p>

## Agent tools

A Claude Code agent that runs in a tab with a column can use its own recap through five MCP tools: `recap_open`,
`recap_search`, `recap_propose_close`, `recap_propose_add` and `recap_proposals`. The tools are off by default. The agent only
proposes. A review model of tab-recap answers `accepted`, `rejected` or `asked`, with a reason. tab-recap applies an accepted
proposal. The agent never writes the ledger.

<p align="center">
  <img src="docs/screens/agent-tools-flow.svg" alt="Claude Code calls the MCP relay. The relay calls the hooks socket of the daemon. The daemon sends proposals to the proposal review. Accepted proposals go to the ledger, which feeds the column and the next prompt." width="760">
</p>

To switch the tools on:

1. Set `TAB_RECAP_AGENT_TOOLS=on` in `config.env`. Restart the daemon.
2. Run `tab-recap hooks install --harness claude`.
3. Run `tab-recap mcp install`.
4. Start a new Claude Code session. Run `claude mcp list`. It shows `tab-recap … ✔ Connected`.
5. Optional: append [`docs/claude-md-section.md`](docs/claude-md-section.md) to `~/.claude/CLAUDE.md`. Then each agent reads the notes
   at the start of a session and after a compaction, and proposes changes while the evidence is recent. The section does nothing in a
   session without the tools.

In an installed plugin, run each `tab-recap` command as `bun bin/tab-recap.ts` in the plugin folder. The
[reference](docs/REFERENCE.md#agent-recap-tools) shows the folder and the other checks.

The agent names a note by its short id: `#` and six or more hex characters.

<p align="center">
  <img src="docs/screens/agent-open-en.png" alt="The answer of recap_open: the open notes, each with a short id" width="560">
  <img src="docs/screens/agent-propose-en.png" alt="A proposal to close a note, and its verdict" width="560">
</p>

At each prompt, the daemon tells the agent what changed since the last prompt. This is the change feed. It is at most 1 500 bytes.

<p align="center">
  <img src="docs/screens/agent-feed-en.png" alt="The change feed at the next prompt: the verdict of a proposal, a note that closed and a note that opened" width="560">
</p>

The agent has no argument that names a session, a tab or a pane. The daemon finds the lane from the Claude Code session id. It
takes the Claude Code lane whose current session is that id. If none matches, it takes the lane whose pane held that session just
before a `/clear`. The pane id is only a fallback for a caller that sends no session id. This works the same in the herdr
terminal UI and in herdr-app. The images show invented notes.

### Skills

The same MCP server serves four skills to Claude Code. A skill is a short set of instructions. Claude Code lists them as `/tab-recap:working-memory`, `/tab-recap:checkpoint`, `/tab-recap:catch-up` and `/tab-recap:troubleshoot`.

- `working-memory`: the rules for the notes. Claude uses it by itself.
- `checkpoint`: type it before `/clear`, `/compact` or a break. The agent brings the notes up to date and reports the answers.
- `catch-up`: type it to see where the work stands. It reads the notes and changes nothing.
- `troubleshoot`: explains each refusal text of the tools.

Skills from MCP servers are a public beta. They need Claude Code 2.1.331 or newer. They do not work in `claude -p`. After an upgrade of
the plugin you do not run `tab-recap mcp install` again. The daemon renews `agent-mcp.mjs` at start. Restart each open Claude Code
session once: `/reload-plugins` and `/reload-skills` do not start the relay again.

## Commands and keys

Run every command as a herdr plugin action with `herdr plugin action invoke tab-recap.<action>`:

| action | what it does |
| --- | --- |
| `start`, `stop`, `toggle` | turn the herdr terminal UI side on or off. Off closes every column. herdr-app keeps its recaps. |
| `show` | the expanded view of the current tab, as a modal |
| `refresh` | recap the current tab now |
| `column` | hide the column of this tab, or show it again |
| `columns` | hide every column, or show them all again |
| `compact` | compact the focused agent (`TAB_RECAP_COMPACT_TARGET` picks the agents) |
| `configure` | the settings modal: agent, model, interface and recap language |
| `status` | the versions, the bound keys, the daemon, the backend, the language, and the state and config paths |

Bind actions to keys in `~/.config/herdr/config.toml`. Then run `herdr server reload-config`:

```toml
[[keys.command]]
key = "prefix+r"
type = "plugin_action"
command = "tab-recap.column"
```

The [guide](GUIDE.md#everyday-use) lists the keys in the column. `j` and `k` or the arrows scroll. `r` recaps now. `c` compacts.
`s` opens the settings. `h` hides the column. Enter opens the expanded view. `q` or Esc closes it.

From a checkout, run the same commands as `bun bin/tab-recap.ts <command>`. `bun bin/tab-recap.ts --help` lists them. An unknown
option exits with code 2.

Exit codes: `0` the command did what you asked. `1` it failed. `2` a usage error. `3` the request is outside what the command covers.

## Configuration

Settings are in `config.env` in the config folder of the plugin. Run `herdr plugin config-dir tab-recap` to print it. By default
it is `~/.config/herdr/plugins/config/tab-recap/config.env`. [`config.example.env`](config.example.env) lists every setting
with its default.

Environment variables win over the file. The exceptions are `TAB_RECAP_LOCALE` and `TAB_RECAP_RECAP_LANG`: for these two, the
file wins, because the settings modal writes it. The daemon reads the file again on every recap. A setting marked *(restart)* takes
effect after the daemon restarts.

| setting | default | what it does |
| --- | --- | --- |
| `TAB_RECAP_AGENTS` | `claude,codex,opencode` | agent kinds that get a column (restart) |
| `TAB_RECAP_BACKEND` | `auto` | the agent that writes the recap: `auto`, `claude`, `codex`, `opencode` or `custom` |
| `TAB_RECAP_CUSTOM_CMD` | empty | your own writer command, for `TAB_RECAP_BACKEND=custom` |
| `TAB_RECAP_LOCALE` | `auto` | the language of the column and the messages |
| `TAB_RECAP_RECAP_LANG` | `ui` | the language of the recap. `ui` follows the interface. |
| `TAB_RECAP_EFFORT` | `medium` | the effort of the recap writer. opencode always uses its own default effort. |
| `TAB_RECAP_CLAUDE_POLICY_ACK` | `off` | `on` lets a Claude job use the Claude login of the machine. When `off`, a Claude job fails and names this key. |
| `TAB_RECAP_COMPACT_TARGET` | `focused` | the agents that `compact` reaches: `focused`, `all`, or kinds such as `claude,codex` |
| `TAB_RECAP_MIN_TAB_COLS` | `110` | tabs narrower than this get the bar (restart) |
| `TAB_RECAP_KEEP_DAYS` | `30` | days that the history of a closed tab stays. `0` keeps everything. |
| `TAB_RECAP_HOOKS` | `on` | Claude Code and Codex call the daemon at the end of each turn. Nothing is installed until you run `tab-recap hooks install` (restart). |
| `TAB_RECAP_HOOKS_RESTORE` | `on` | the restore text after a compaction reaches the agent through its `SessionStart` hook |
| `TAB_RECAP_AGENT_TOOLS` | `off` | the agent tools. Nothing is registered until you run `tab-recap mcp install` (restart). |
| `TAB_RECAP_REVIEW_BY`, `_MODEL`, `_EFFORT` | the curator's | the model job that judges proposals. `TAB_RECAP_REVIEW_BY=off` refuses every proposal. |
| `TAB_RECAP_HOOKS_FEED` | `on` when `TAB_RECAP_AGENT_TOOLS` is `on`, else `off` | the change feed at each Claude prompt. It needs `tab-recap hooks install`. |
| `TAB_RECAP_SELF_ROLL` | `on` | after a plugin upgrade, the daemon restarts itself on the new code when it is idle (restart) |
| `TAB_RECAP_TIMING_EVENTS` | `on` | autocompact also decides when a piece of work ends. `off` keeps the timer only (restart). |
| `TAB_RECAP_SESSION_SCOPES` | `on` | one recap for each agent session, the same in every tab that shows it. `off` goes back to one recap for each tab (restart). |
| `TAB_RECAP_VIEW_SERVER` | `on` | the column, the bar and the modal draw from the daemon. `off` stops the view server (restart). |

The settings for models, compaction, handoff, autocompact and telemetry are in [`config.example.env`](config.example.env) and in
the [configuration reference](docs/REFERENCE.md#configuration-reference).

## Documentation

- [llms.txt](llms.txt): a procedure for an AI agent to install and check everything.
- [GUIDE.md](GUIDE.md): install, first run, everyday use, the agent tools and troubleshooting.
- [docs/REFERENCE.md](docs/REFERENCE.md): the design, the agent tools, the desktop app, every setting, the state and the eval scripts.
- [CONTEXT.md](CONTEXT.md): the vocabulary of the code.
- [../desktop/README.md](../desktop/README.md): the desktop mod for herdr-app.
- [ROADMAP.md](ROADMAP.md): what is shipped and what is planned.

## Troubleshooting

Start with `herdr plugin action invoke tab-recap.status`. With herdr-app only, run `tab-recap-desktop status`, because the
first command needs a running herdr server. The [troubleshooting section of the guide](GUIDE.md#troubleshooting)
has more.

- **"No recap writer found"**: no agent is on your `PATH`. Install `claude`, `codex` or `opencode`, or set `TAB_RECAP_BACKEND`
  and `TAB_RECAP_CUSTOM_CMD`.
- **No column appears**: the tab needs an agent of a kind in `TAB_RECAP_AGENTS`. The daemon must be on (`tab-recap.start`).
- **The column keeps closing**: the daemon reopens a column that you close, at most 3 times in 2 minutes. Then it leaves the
  column closed for 10 minutes. To hide a column for good, use `tab-recap.column`.
- **A link does not open**: hold Ctrl while you click. Your terminal must pass the modified click to herdr.
- **`claude mcp list` does not show `tab-recap`**: run `tab-recap mcp install` again. See [Agent tools](#agent-tools).
- **Anything else**: `daemon.log` in the state folder records the runs and the errors of the daemon.

## Support

Ask questions and report bugs in [GitHub issues](https://github.com/crisap94/herdr-plugins/issues/new/choose).
See [SUPPORT.md](../SUPPORT.md).

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) covers the setup and the gates: `bash gates/run.sh lint` and `bash gates/run.sh test`, run in
this folder. The rules for every plugin are in [../CONTRIBUTING.md](../CONTRIBUTING.md).

## Security

Report a vulnerability in private, not as a public issue. See [SECURITY.md](../SECURITY.md).

## License

[MIT](../LICENSE).
