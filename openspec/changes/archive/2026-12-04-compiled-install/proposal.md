# Proposal: tab-recap runs from a Bun binary compiled at install, with source as the fallback

## Why

Every herdr key binding, event and plugin pane runs `bun bin/tab-recap.mjs <word>` or `bun src/<x>/launch.mjs`. Each start parses
about 1 149 TypeScript modules before it does anything, which costs 320 to 390 ms. A prototype compiled build
(`bun build --compile --bytecode --format=esm --minify`) ran `status` in 70 to 80 ms. The prototype is unusable as it stands:
the code finds its own files relative to its source (the plugin version, the launchers, the slot files), and in a compiled binary
that source is not on disk. This change makes the compiled path correct and makes it the default, without making it the only one:
the source stays the fallback and the development path.

## What changes

- A new capability `compiled-install` in tab-recap: how the plugin is compiled at install, how a command picks the binary or the
  source, and how a plugin process starts another.
- One compiled entry, `bin/compiled.ts`, dispatches every command word and the four launch kinds (daemon, column, setup,
  compact) through literal imports the bundler follows. `bun bin/build.ts` compiles it to `dist/tab-recap` and writes
  a stamp (plugin version, Bun version, source fingerprint) beside it. `dist/` is git-ignored.
- `herdr-plugin.toml` gets a second `[[build]]` entry that runs the build in a soft mode (a failure is reported and exits 0), and
  every command, event, action and pane starts `bun bin/run.ts ...`. `bin/run.ts` is a Bun file that spawns the binary when it
  is present and fresh, and otherwise loads today's source entry points in its own process. Every entry of the plugin is Bun; no shell is added.
- One lookup, `src/host/install.mjs`, says whether the process is compiled and where the plugin root is, and replaces the
  source-relative lookups in the code (the version read, the launchers, the daemon spawn, the relay's root). It also builds the line
  for starting a plugin process: the running install's own line, and the line of another install through its `bin/run.ts`.
- The Bun version policy is not run by a compiled process (the binary carries its Bun); from source it is unchanged.
- `slotDefault` and the `hooks` command read a static map instead of a computed import.
- The process table recognises the compiled daemon's command line as a daemon.
- `ci/install-smoke.sh` also builds the binary, runs `status` through `bin/run.ts`, and checks that a stale or opted-out binary
  falls back to source.
- Docs: the README, GUIDE and REFERENCE install and develop sections; `CONTEXT.md` nouns **Compiled binary**, **Run script**,
  **Plugin root**; `openspec/config.yaml`'s context line.

## Out of scope

- Any dependency change: no runtime or dev package is added; `@anthropic-ai/claude-agent-sdk` stays external because
  `@stateforge-labs/harness-adapters` imports it only as an optional peer on a path tab-recap never takes.
- Windows (the manifest declares linux and macos), and cross-compiling a binary for another platform.
- Shipping a prebuilt binary in a release: the binary is built on the machine that installs the plugin.
- `claude-code/`, `desktop/` and the user's own `tab-recap-desktop` shim: `bin/tab-recap-desktop.mjs` keeps working as it does, from
  source, and spawns the daemon the same way the other commands do.
- `src/daemon/launch-desktop.mjs`, the launcher an old shell may still run: it stays a source launcher.
- A live check on a real herdr (an unchecked task): herdr's behaviour when a build step fails is unverified here.

## Changelog label

`changelog::changed`. The plugin's commands, columns and daemon start several times faster and run from a compiled file by default.
