# Tab Recap

[![ci](https://github.com/crisap94/herdr-plugins/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/crisap94/herdr-plugins/actions/workflows/ci.yml)

A recap column beside every [herdr](https://github.com/ogulcancelik/herdr) tab with a coding agent: the goal,
what is happening now and what needs you, kept as a ledger of facts so a long session keeps its thread.

```text
 Payments API migration
 ● idle · claude · recap 2m ago
 ⚑ idle 12m ago · feat/x · 7 unmerged · dirty
 › keep the old endpoint until Friday

 GOAL
 Move checkout to the v2 API
 NOW
 • Running CI on !940
 NEEDS YOU
 • Approve the prod deploy
 DONE · DECISIONS · NEXT · LINKS
```

- **A column per tab.** A tab with an agent of a kind in `TAB_RECAP_AGENTS` gets a column beside it.
- **A bar on a narrow tab.** A tab narrower than `TAB_RECAP_MIN_TAB_COLS` columns gets a one-row bar along the bottom.
- **A ledger of facts.** The recap lists the facts of each task, with their time and, for a decision, its reason.
- **Your agent writes it.** `claude`, `codex` or `opencode` writes the recap, or your own command does.
- **One daemon for both herdr programs.** The same daemon serves the herdr TUI and herdr-app from one store. A session shown in both is
  summarised once, and each tab shows the other's open tasks under its own, read-only.
- **Clickable references.** Merge requests, pull requests, issues, commits, branches and files open on Ctrl-click.

## Contents

- [Requirements](#requirements)
- [Install](#install)
- [First use](#first-use)
- [Commands and keys](#commands-and-keys)
- [Configuration](#configuration)
- [Documentation](#documentation)
- [Troubleshooting](#troubleshooting)
- [Support](#support)
- [Contributing](#contributing)
- [Security](#security)
- [License](#license)

## Requirements

- herdr 0.9.0 or newer.
- Bun 1.4.4 or newer on the PATH of herdr's server, not only of your shell: the install uses it to fetch the
  dependencies and to compile the plugin, and the plugin runs from its source with it when the compiled file is
  missing or stale. The [platform notes](docs/REFERENCE.md#platform-notes) show how to fix a missing PATH.
- Linux or macOS.
- At least one agent on the PATH: `claude`, `codex` or `opencode`, or your own command
  (`TAB_RECAP_CUSTOM_CMD`).

## Install

```bash
herdr plugin install crisap94/herdr-plugins/tab-recap   # from a checkout: herdr plugin link ./tab-recap
herdr plugin action invoke tab-recap.start               # turn the daemon on
```

The install runs two `[[build]]` steps of `herdr-plugin.toml`: `bun install --frozen-lockfile --production`, then
`bun bin/build.ts --soft`, which compiles the plugin into one binary, `dist/tab-recap` (about 115 MB, a copy of Bun
with the plugin inside). Every command, key binding, event and pane starts `bun bin/run.ts`, which runs that binary and so
starts about three times faster (a `status` took 42 ms instead of 131 ms). If the compile fails, or the binary is missing or older than the code, `bin/run.ts`
runs the source in the same Bun instead: nothing breaks, it only starts slower. Bun is the only runtime. The recap engine
lives in the `session-ledger` package of the same repository (`packages/session-ledger`), and the install links it
from there: nothing extra is downloaded.

Working on the plugin? A linked checkout (`herdr plugin link ./tab-recap`) runs the source as soon as you edit a file,
because the binary is then older than the code; `bun bin/build.ts` compiles again, and `TAB_RECAP_FROM_SOURCE=1` in the
environment of herdr's server makes `bin/run.ts` ignore the binary altogether.

To turn the herdr TUI side off, run `herdr plugin action invoke tab-recap.stop`. It closes every column and stays off until
you start it again; herdr-app keeps its recaps, and the daemon exits only when `tab-recap-desktop stop` has been run too. To remove the plugin, run `herdr plugin uninstall tab-recap`.

## First use

Open a tab with a `claude` or `codex` agent. A column appears beside it. The recap fills in when the agent finishes a
turn; press `r` in the column to write it now.

Check the plugin at any time:

```bash
herdr plugin action invoke tab-recap.status
```

It prints one line per item:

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

The state folder is `~/.local/state/herdr/plugins/tab-recap/` by default. The daemon log is `daemon.log` in it. The daemon keeps the folder to
you alone (0700) and the database, its write-ahead files and its backups at 0600: the recaps carry the gist of your prompts.
The [guide](GUIDE.md) walks through everyday use.

## Commands and keys

Every command is a herdr plugin action, run with `herdr plugin action invoke tab-recap.<action>`:

| action | what it does |
| --- | --- |
| `start`, `stop`, `toggle` | turn the herdr TUI side on or off; off closes every column and stays off, and herdr-app keeps its recaps |
| `show` | the current tab's expanded view, as a modal |
| `refresh` | recap the current tab now |
| `column` | hide this tab's column, or show it again |
| `columns` | hide every column, or show them all again |
| `compact` | compact the focused agent (`TAB_RECAP_COMPACT_TARGET` picks the agents) |
| `configure` | the settings modal: agent, model, interface and recap language |
| `status` | the versions, the bound keys, the daemon, the backend, the recap language and where it was set (settings file, environment variable or system language), and the state and config paths |

Bind actions to keys in `~/.config/herdr/config.toml`, then run `herdr server reload-config`:

```toml
[[keys.command]]
key = "prefix+r"
type = "plugin_action"
command = "tab-recap.column"
```

The [guide](GUIDE.md#everyday-use) lists the bindings and the keys inside the column: `j`/`k` or the arrows scroll, `r`
recaps now, `c` compacts, `s` opens the settings, `h` hides the column, Enter opens the expanded view, and `q` or Esc
closes it.

From a checkout, the same commands run through `bun bin/tab-recap.ts <command>`. `bun bin/tab-recap.ts --help` lists
them. An unknown option exits with code 2.

Exit codes: `0` the command did what was asked, `1` it failed, `2` a usage error, `3` the request is outside what the
command covers.

## Configuration

Settings live in `config.env` in the plugin's config folder, printed by `herdr plugin config-dir tab-recap`
(by default `~/.config/herdr/plugins/config/tab-recap/config.env`). [`config.example.env`](config.example.env) lists
every setting with its default.

Environment variables win over the file, except for `TAB_RECAP_LOCALE` and `TAB_RECAP_RECAP_LANG`: for these two the file, which the settings modal writes, wins. The file is re-read on every recap. Settings marked *(restart)* in the
example take effect after the daemon restarts.

| setting | default | what it does |
| --- | --- | --- |
| `TAB_RECAP_AGENTS` | `claude,codex,opencode` | agent kinds that get a column (restart) |
| `TAB_RECAP_BACKEND` | `auto` | the agent that writes the recap: `auto`, `claude`, `codex`, `opencode`, or `custom` |
| `TAB_RECAP_CUSTOM_CMD` | empty | your own writer command, used with `TAB_RECAP_BACKEND=custom` |
| `TAB_RECAP_LOCALE` | `auto` | the language of the column and the messages |
| `TAB_RECAP_RECAP_LANG` | `ui` | the language the recap is written in; `ui` follows the interface |
| `TAB_RECAP_EFFORT` | `medium` | the effort of the recap writer; opencode always runs at its own default effort, because its effort setting is not measured |
| `TAB_RECAP_CLAUDE_POLICY_ACK` | `off` | `on` lets a Claude job run on the Claude login the machine already holds; off, a Claude job fails and names this key |
| `TAB_RECAP_COMPACT_TARGET` | `focused` | which agents `compact` reaches: `focused`, `all`, or kinds such as `claude,codex` |
| `TAB_RECAP_MIN_TAB_COLS` | `110` | tabs narrower than this get the bar instead of a column (restart) |
| `TAB_RECAP_KEEP_DAYS` | `30` | days a closed tab's history is kept; `0` keeps everything |
| `TAB_RECAP_HOOKS` | `on` | Claude Code and Codex call the daemon at each turn's end, so a recap is written once per turn; nothing is installed until `tab-recap hooks install` (restart) |
| `TAB_RECAP_AGENT_TOOLS` | `off` | a Claude Code agent can read its session's recap and propose closing or adding a fact through MCP tools; the plugin reviews every proposal and applies the accepted ones, the agent never writes the recap; nothing is registered until `tab-recap mcp install` (restart; deny rules for the state folder are in [docs/REFERENCE.md](docs/REFERENCE.md#agent-recap-tools)) |
| `TAB_RECAP_REVIEW_BY` / `_MODEL` / `_EFFORT` | the curator's | the model job that judges the proposals of a lane's agent (only with `TAB_RECAP_AGENT_TOOLS=on`; `off` tells the agent that the review is off on this machine, and every proposal is refused) |
| `TAB_RECAP_HOOKS_FEED` | `on` when `TAB_RECAP_AGENT_TOOLS` is `on`, else `off` | at a Claude prompt the daemon tells the agent, in at most 1 500 bytes, what changed in its session's ledger since its last prompt (verdicts of its proposals, facts the writer or you closed or added), and gives the agent its facts back at the first prompt after `/clear` or a resume; needs `tab-recap hooks install` to have written the `UserPromptSubmit` entry |
| `TAB_RECAP_SELF_ROLL` | `on` | after a plugin upgrade the daemon restarts itself on the new code once idle; `off` keeps the old code until you restart it (restart) |
| `TAB_RECAP_TIMING_EVENTS` | `on` | autocompact decisions are also taken when a piece of work finishes, not only on the timer; `off` keeps the timer only (restart) |
| `TAB_RECAP_SESSION_SCOPES` | `on` | one recap per agent session: every tab that shows it, in the herdr TUI or herdr-app, shows the same open items, written once per turn; `off` (or `TAB_RECAP_SESSION_SHARE=off`) goes back to one recap per tab (restart) |
| `TAB_RECAP_VIEW_SERVER` | `on` | the column, the bar and the modal draw from the daemon through the relay pane; `off` stops the daemon's view server and the Recap panes show that the daemon is not reachable; there is no in-process column any more (restart) |

The models, compaction, handoff, autocompact and telemetry settings are in
[`config.example.env`](config.example.env) and in the [configuration reference](docs/REFERENCE.md#configuration-reference).

## Documentation

- [GUIDE.md](GUIDE.md): install, first run, everyday use and troubleshooting.
- [docs/REFERENCE.md](docs/REFERENCE.md): how the recap is kept, the expanded view, compaction, handoff, autocompact,
  the models, the desktop app, the other tools, the settings and the state.
- [CONTEXT.md](CONTEXT.md): the vocabulary the code uses.
- [../desktop/README.md](../desktop/README.md): the desktop mod for the herdr app.
- [ROADMAP.md](ROADMAP.md): what has shipped and what is planned.

## Troubleshooting

Start with `herdr plugin action invoke tab-recap.status`. The [guide's troubleshooting section](GUIDE.md#troubleshooting)
has more.

- **"No recap writer found"**: no agent was found on your `PATH`. Install `claude`, `codex` or `opencode`,
  or set `TAB_RECAP_BACKEND` and `TAB_RECAP_CUSTOM_CMD`.
- **No column appears**: the tab needs an agent of a kind in `TAB_RECAP_AGENTS`, and the daemon must be on
  (`tab-recap.start`).
- **The column keeps closing**: the daemon reopens a column you close, at most 3 times in 2 minutes. After that it
  leaves the column closed for 10 minutes. To hide a column for good, use `tab-recap.column`.
- **A link does not open**: hold Ctrl while clicking. Your terminal must pass the modified click to herdr.
- **Anything else**: `daemon.log` in the state folder records the daemon's runs and errors.

## Support

Ask questions and report bugs in [GitHub issues](https://github.com/crisap94/herdr-plugins/issues/new/choose).
See [SUPPORT.md](../SUPPORT.md).

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) covers the setup and the gates: `bash gates/run.sh lint` and `bash gates/run.sh test`, run in this
folder. The rules shared by every plugin are in [../CONTRIBUTING.md](../CONTRIBUTING.md).

## Security

Report a vulnerability privately, not as a public issue. See [SECURITY.md](../SECURITY.md).

## License

[MIT](../LICENSE).
