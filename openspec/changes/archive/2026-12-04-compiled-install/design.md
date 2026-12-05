# Design: tab-recap runs from a Bun binary compiled at install, with source as the fallback

## Context

| Fact | Where |
| --- | --- |
| Every manifest command is `bun bin/tab-recap.mjs <word>` or `bun src/<x>/launch.mjs`; a start parses about 1 149 modules, 320 to 390 ms | `herdr-plugin.toml` |
| herdr runs every `[[build]]` entry at install and update (its record stores `build` as a list); whether it aborts the install when a step fails is unverified | `~/.config/herdr/plugins.json` shape, owner to check live |
| `bun build bin/tab-recap.ts --compile --bytecode --format=esm --minify --external @anthropic-ai/claude-agent-sdk` ran `status` in 70 to 80 ms; plain `--bytecode` fails on top-level await; the SDK is only an optional peer that `harness-adapters` imports on a path tab-recap never takes, and without `--external` the bundle fails | prototype |
| In a compiled binary `import.meta.url` is `file:///$bunfs/root/<name>`, `process.execPath` is the binary (a symlink is resolved) and `process.argv` is `[bun, /$bunfs/root/<name>, ...args]` | measured on Bun 1.4.4 |
| Source-relative lookups (`import.meta.url`) in 18 places: the plugin version, four launcher paths, the daemon spawn, the relay's root, a computed slot import, the `hooks` slot import, and dev scripts | `src/adapters/os/plugin-version.ts`, `bin/ensure-daemon.ts`, `bin/cli-actions.ts`, `bin/desktop-daemon.ts`, `bin/commands/pane.ts`, `bin/commands/hooks.ts`, `bin/command-table.ts`, `src/column/command.ts`, `src/daemon/slots/roll.ts`, `src/pane/relay-main.ts` |
| A plugin process starts another from `process.execPath` and a launcher path in six places | `roll.ts`, `slots/view.ts`, `pane/relay.ts`, `bin/ensure-scope.ts`, `bin/commands/pane.ts` |
| The daemon is recognised by a command line that runs `daemon/launch.mjs` | `src/adapters/os/process-table.ts` |
| An update lands in a new checkout path; the daemon's self-roll starts the active install's `bin/tab-recap.mjs` | `src/daemon/slots/roll.ts`, `src/adapters/herdr/active-install.ts` |

## Decisions

### D1. One compiled entry that dispatches by word

`bin/compiled.ts` calls `dispatch(argv)` of `bin/dispatch.ts`. The first word `launch` followed by `daemon`, `column`, `setup` or
`compact` loads that composition root (`src/daemon/main.ts`, `src/pane/relay-main.ts`, `src/setup/main.ts`,
`src/compact/main.ts`); any other argument list goes to `bin/tab-recap.ts`, which is the command line as before. Each is a literal
`import()` in a static table, so the bundler follows it, and the modules of a kind load only when that kind runs.

`launch` is a prefix and not the bare kind because `column` and `compact` are also command words (`tab-recap column` hides this
tab's column). An unknown kind prints a usage line and exits 2; no command word is shadowed.

The launchers (`bin/tab-recap.mjs`, `src/*/launch.mjs`) stay what they are: plain JavaScript for a Bun that cannot run TypeScript,
which the run script's source fallback still uses. The compiled entry does not call them, so the Bun version policy
(`src/host/policy.mjs`) is not run by a compiled process; the build runs `bunAtLeast` instead and compiles nothing on a Bun below `MIN_BUN`
(no binary, no stamp, one line on stderr, exit 0), so a binary is only ever built by a supported Bun. From source it is unchanged.

### D2. The build: `bin/build.ts`, atomic, stamped, never fatal at install

`bin/build.ts` compiles `bin/compiled.ts` with `Bun.build({ compile, bytecode, format: 'esm', minify, external })` to
`dist/tab-recap.<pid>.tmp`, then renames it to `dist/tab-recap` (a rename replaces a binary a running process still executes; a write
would fail with `ETXTBSY`), then writes `dist/tab-recap.stamp`:

```text
version=3.14.1
bun=1.4.4
fingerprint=<sha256 of every source input>
```

The stamp is removed before the compile starts and written last, so a build that dies half-way leaves no stamp and the run script
runs the source. The inputs are `src/`, `bin/`, `package.json`, `herdr-plugin.toml`, `../bun.lock` and `../packages/*/{src,package.json}`
(the workspace packages are bundled in). A build over unchanged inputs and Bun finds the same stamp, compiles nothing and only
refreshes the modification times of the binary and the stamp (a `git checkout` that touched files would otherwise leave the binary
looking stale to the run script for ever).

There is no `build` script in `package.json`: `ci/check-track.ts` refuses a change to `scripts` outside the FND and CI tracks, and
this change is on its own track. The build is `bun bin/build.ts`; an alias can follow on a CI track.

The manifest runs `bun bin/build.ts --soft` as the second `[[build]]` entry. With `--soft` a failure prints one line to stderr and
exits 0; without it (`bun bin/build.ts`, CI) it exits 1. herdr's reaction to a failed build step is unverified, so the install step never
fails: an install that aborts on a build failure would turn a compiler problem into a missing plugin, and an install that ignores
it would leave a plugin with no binary, which runs from source. The manifest carries no comment about this: the rule is here.

### D3. The run script: one decision point, in Bun

`bin/run.ts` (the manifest runs it as `bun bin/run.ts`; the owner's rule is that everything is Bun) is the only place that decides
between the binary and the source. It spawns `dist/tab-recap` when all of these hold, else loads the source entry point of the same word:

1. `TAB_RECAP_FROM_SOURCE` is unset or empty (the operator's switch).
2. `dist/tab-recap` is executable and `dist/tab-recap.stamp` exists.
3. The stamp's first line is `version=` and the manifest's `version`.
4. No input file or folder is newer than the binary (`statSync` over the same inputs the build fingerprints, plus their folders, so an added or removed file counts).

Rule 4 is what protects a developer's linked checkout: any edit under `src/`, `bin/` or a workspace package makes the binary stale
and the next start runs the source with no flag to remember, until `bun bin/build.ts` is run again. Rule 3 protects an update that lands
in the same folder: the version changes before the build runs. Rule 1 is for the developer who wants the source whatever the
stamp says. Every rule fails towards the source.

The launcher costs one Bun start (about 13 ms over the binary run directly, see the table in the MR description) and the `statSync` walk; the
fresh path then spawns the binary with `Bun.spawn`, the terminal inherited (a pane keeps its tty), passes its exit code on and re-raises a fatal
signal; `SIGTERM` and `SIGHUP` sent to the launcher are forwarded (`SIGINT` too when stdin is not a terminal, since a terminal delivers it to both).
The source fallback imports the launcher in the same process after setting `process.argv` as `bun <launcher> <rest>` had it, so it costs no
second Bun. A compiled binary cannot decide for a stale copy of itself, which is why the decision is outside it. Why a `statSync` walk and not the stamp's fingerprint: the fingerprint needs every file read (tens of
milliseconds), while a start must stay near the binary's own start-up; the fingerprint is used by the build to skip work.

### D4. One lookup for the plugin root and the mode

`src/host/install.mjs` (plain JavaScript with a `.d.mts`, in `src/host/` where host probes are allowed and where
`launch.mjs` lives) answers `installOf()`: `{ mode, root, execPath }`. A module whose `import.meta.url` starts with
`file:///$bunfs/` is compiled, and its root is the parent of the folder of `process.execPath` (the binary is `<root>/dist/tab-recap`);
otherwise the root is the checkout the module sits in. It imports only `node:` modules, so the column relay's closure
(`test/pane/relay-closure.test.ts`) admits it without admitting anything heavier.

The version (`plugin-version.ts`), the daemon spawn (`ensure-daemon.ts`, `cli-actions.ts`, `desktop-daemon.ts`), the relay's root
(`relay-main.ts`), the self-roll's own launcher (`roll.ts`) and the `configure` hint use it. The 18 source-relative sites split into: those
replaced by `installOf()`; the launchers, which are source-only by definition and keep `import.meta.url`; and `bin/check-protocol-names.ts`
and `bin/protocol-manifest.ts`, which are gate scripts that run from source and are never in the binary.

### D5. One way to start a plugin process

`ownLine(install, kind, args)` is the line for a process of the same install: `[binary, launch, <kind>, ...]` when compiled
(`<kind>` `command` is just `[binary, ...words]`), `[execPath, <root>/<launcher>.mjs, ...]` from source, today's line with the Bun that
ran the parent. A compiled daemon line also carries `<root>/src/daemon/launch.mjs` as a last word that the entry ignores, so the command
line still matches the `daemon/launch.mjs` pattern of the versions before the binary: after a downgrade their `ensure` and `stop` still
find it and start no second daemon. A compiled parent needs no freshness check for its own child: the child is its own file. It replaces the
`process.execPath` plus launcher pairs of `ensure-scope.ts`, `slots/view.ts` and `commands/pane.ts`.

`runLine(root, kind, args, install)` is `[<runtime>, <root>/bin/run.ts, ...]`, with the Bun that ran the parent (`bun` when it is compiled), for a process that hands over to another install or to whatever the
disk holds now: the column's in-place `execve` after the plugin version on disk changed (the binary there may not be built yet, or may be
stale), and the daemon's self-roll waiter through `handOverLine`, which starts `<runtime> <root>/bin/run.ts ensure` for an install that has
the run script and `<runtime> <root>/bin/tab-recap.mjs ensure` for an older one (a rollback to a version before this change still rolls).
So the freshness decision stays in `bin/run.ts`, and a source process that sees a new compiled install starts it compiled. The runtime is the Bun
that ran the parent, as on main (`process.execPath`), not `bun` resolved through `PATH`, and the run script loads the source in that same Bun.

`ensureDaemon` takes the `line` to spawn instead of a `launcher` path; its callers derive it with `ownLine(installOf(), 'daemon')`, and a test passes the line of a compiled install.

### D6. Static maps for the two computed imports

`slotDefault` read `import(new URL(`${slot}.ts`, folder))`, which the bundler cannot follow. It reads a map from slot name to a
literal `import()` (`hooks`, `view`, `roll`, `timing`); an unknown or broken slot still counts as off. `bin/commands/hooks.ts`
imports `defaultOn` from `slots/hooks.ts` statically.

### D7. The daemon in the process table, both forms

`commandKind` accepts `daemon/launch.mjs`, `daemon/launch-desktop.mjs`, and a command line that has `tab-recap launch daemon`. The compiled daemon's line also matches the first form (D5), so the check is the same in both directions of an update. A process that
is the old plugin's daemon (from source) and a new one (compiled) are both daemons to `status`, `stop` and the takeover, so an update
across the two forms stops the old daemon and starts the new.

### D8. `status` and the install

`status` prints the Bun's path and version on its `bun` line, as before: compiled, the path is the binary and the version is the Bun it
carries, which tells the operator which form runs without a new message (the message catalogs have a golden test).
`ci/install-smoke.sh` runs the soft build, then `status` through `bin/run.ts`, then checks `TAB_RECAP_FROM_SOURCE=1`, a touched source
file and a missing stamp each fall back to source (the line of `status` shows the bun path), and keeps the source smoke. It also runs, under `env -i` with scratch state and no herdr socket, the commands that go through the static slot map and the store, `launch nope`, and the compiled daemon (start, found by `status`, stopped).

## Deviations from the first design, and why

| First design | Done | Why |
| --- | --- | --- |
| A child is `[binary, kind, ...]` when compiled | `[binary, launch, kind, ...]`; a command word is `[binary, word]` | `column` and `compact` are command words as well as pane kinds; a prefix keeps both |
| The relay's `execve` and the self-roll target "the new install's binary when it exists" | They start the install's `bin/run.ts` (`<bun> <root>/bin/run.ts`) and let it decide | The existence of a file is not freshness: the binary of a freshly updated folder may be absent, half-built or stale, and a second copy of that check would have to agree with the first one forever |
| The desktop daemon is a launch kind | No: `launch daemon` is the one daemon; `launch-desktop.mjs` stays a source launcher | `bin/desktop-daemon.ts` already starts `src/daemon/launch.mjs`; `launch-desktop.mjs` only exists for an old shell, and the process table already counts it |
| A `build` script in `package.json` | `bun bin/build.ts` | `ci/check-track.ts` (see D2) |
| The run script is POSIX `sh` (first design) | `bin/run.ts`, a Bun file | The owner's rule: everything is Bun. It costs one Bun start over the shell (measured in the MR description) and removes the second language |
| The stamp is compared by the run script | The run script compares the stamp's version line and the modification times; the fingerprint is compared by the build | A hash of the sources on every start would cost tens of milliseconds |
| `ensureDaemon({ launcher })` | `ensureDaemon({ line })`, a command and its arguments | A compiled launch has no launcher file |
| `bin/tab-recap-desktop.mjs` "must work in both modes" | Unchanged, from source; its daemon start goes through `ownLine` like the other commands | The user's shim runs it with Bun from the checkout; it needs no binary of its own |

## Hand-written pieces kept

| Piece | Why no built-in fits |
| --- | --- |
| `bin/build.ts` stamp and fingerprint | `bun build` writes a binary and nothing about the plugin version or the inputs it came from; the run script and the idempotent rebuild need both |
| `bin/run.ts` | herdr runs a command, not a condition; "binary if fresh else source" needs a small program that starts first. It is a Bun file, so the fresh path pays one Bun start |
| `src/host/install.mjs` | `import.meta.url` and `process.execPath` are the only facts a process has; Bun offers no "plugin root". It is plain JavaScript because the relay's closure admits no TypeScript-only helper beyond `node:` |
| `bin/dispatch.ts` | A bundle has one entry; the four launch kinds and the command line need a table the bundler can follow |

## Risks

- Disk and time: the binary is about 115 MB (a copy of Bun), built on the installing machine in about 1.5 s. It is git-ignored and
  removed with the plugin.
- A second copy of the plugin's code runs from the binary while the source is on disk: a developer who edits the source and forgets
  to rebuild gets the source (rule 4), never the stale binary. A process started by a stale `launch daemon` of a binary that was
  replaced in place keeps running the old code until the daemon's self-roll or a restart, as a daemon did before.
- The freshness walk compares modification times: a clock that moves backwards, or a tool that sets old times on new files
  (`cp -p`, `rsync -t`, a tarball), can make an edited file look old. The run script then keeps a binary that is stale. The version
  rule and `bun bin/build.ts` (which re-compiles on a changed fingerprint) cover updates; a developer in that situation uses
  `TAB_RECAP_FROM_SOURCE=1`.
- herdr's behaviour when a build step fails, and which working directory it gives a build step, are unverified here: the second entry assumes
  the plugin root, as the first does (`bun install` finds `package.json`). Task 5.1 is the owner's live check.
- The relay re-executes through `bin/run.ts`, so `process.argv` of the new process differs; nothing reads it.
- `launch-desktop.mjs` and the user's own `tab-recap-desktop` shim run from source and are unchanged; the daemon they start is
  started through the same line as every other.
