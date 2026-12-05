# tab-recap/compiled-install Specification

## Purpose
How tab-recap is compiled when herdr installs it, how each command, pane and daemon start chooses between the compiled binary and
the source, and how one plugin process starts another in either mode. The source stays the fallback and the development path.

## Requirements

### Requirement: The install compiles the plugin and never depends on it

The plugin's `[[build]]` entries SHALL install its dependencies and then compile one binary, `dist/tab-recap`, with a stamp that
records the plugin version, the Bun version and a fingerprint of the sources. A build that fails SHALL report why, remove the stamp,
exit 0 when asked to be soft and exit 1 otherwise, and SHALL leave the plugin runnable from source. A build over unchanged sources
SHALL not compile again.

#### Scenario: The build succeeds

- **WHEN** the soft build runs over a checkout
- **THEN** `dist/tab-recap` SHALL exist and its stamp SHALL name the manifest's version

#### Scenario: The build fails during an install

- **WHEN** the compiler fails while herdr installs the plugin
- **THEN** the build SHALL exit 0, the stamp SHALL be absent and every command SHALL run from source

#### Scenario: Nothing changed

- **WHEN** the build runs again over the same sources and the same Bun
- **THEN** it SHALL not compile and SHALL leave a binary that the run script still counts as fresh

### Requirement: Every start goes through the run script, which picks the binary or the source

Every command, event, action and pane of the manifest SHALL start `bun bin/run.ts`, a Bun file. The run script SHALL spawn `dist/tab-recap` with
the terminal inherited, and pass on its exit code and any fatal signal, only when the binary is executable, its stamp names the manifest's version,
no source input is newer than the binary and `TAB_RECAP_FROM_SOURCE` is unset or empty; otherwise it SHALL load the source entry point of the same
word or launch kind in its own process.

#### Scenario: A fresh binary

- **WHEN** `bin/run.ts status` runs beside a fresh binary
- **THEN** the binary SHALL answer

#### Scenario: A source file was edited after the build

- **WHEN** a file under `src/` is newer than the binary
- **THEN** `bin/run.ts` SHALL run the source, so a linked checkout never runs stale code

#### Scenario: The operator opts out

- **WHEN** `TAB_RECAP_FROM_SOURCE=1` is set
- **THEN** `bin/run.ts` SHALL run the source

### Requirement: A compiled process finds the plugin root without its source

A process SHALL know whether it is compiled and where the plugin root is from one lookup: the checkout when it runs from source, the
parent of the binary's folder when it is compiled. The plugin version, the launchers, the daemon spawn and the column relay SHALL
use that lookup and no other source-relative path.

#### Scenario: The version of a compiled process

- **WHEN** a compiled process reads the plugin version
- **THEN** it SHALL read `herdr-plugin.toml` in the plugin root and name the manifest's version

### Requirement: A plugin process starts another through one line

A plugin process SHALL start another of the same install as `[binary, launch, <kind>]` when it is compiled, with the daemon's launcher path
as a last word that the entry ignores, and as `[bun, <launcher>.mjs]` when it runs from source, where `bun` is the Bun that ran it.

#### Scenario: The daemon is started by a compiled command

- **WHEN** a compiled `start` finds no daemon
- **THEN** it SHALL spawn its own binary with `launch daemon <root>/src/daemon/launch.mjs`

#### Scenario: The daemon is started by a command from source

- **WHEN** `start` runs from source
- **THEN** it SHALL spawn the Bun that ran it on `src/daemon/launch.mjs`, as before

### Requirement: A hand-over starts the other install's run script

A process that hands over to another install (the column's in-place re-exec and the daemon's self-roll) SHALL start that install's
`bin/run.ts` on the Bun that ran it (`bun` when it is compiled), so the other install decides between its own binary and its source.

#### Scenario: A hand-over to a new install

- **WHEN** the daemon rolls to an install that has `bin/run.ts`
- **THEN** the waiter SHALL start the Bun that ran it, or `bun` when it is compiled, on `<root>/bin/run.ts ensure`, and for an install without `bin/run.ts` on `<root>/bin/tab-recap.mjs ensure`

### Requirement: The build refuses a Bun that is too old

A build on a Bun older than the plugin needs SHALL compile nothing, remove the binary and the stamp, say why and exit 0, so a binary
exists only for a supported Bun.

#### Scenario: A Bun that is too old

- **WHEN** the build runs on Bun 1.0.0
- **THEN** it SHALL leave no binary and no stamp, name the Bun it found and exit 0

### Requirement: A compiled process does not check the Bun version

A compiled process SHALL skip the Bun version policy, because the binary carries the Bun it was built with and is only built by a Bun
that passes the policy. A process from source SHALL check it as before.

#### Scenario: Source on an old Bun

- **WHEN** a command runs from source on Bun 1.0.0
- **THEN** it SHALL refuse with the steps to install Bun 1.4.4 or newer

### Requirement: The daemon is recognised in both forms

The process table SHALL count a process as the daemon when its command line runs `daemon/launch.mjs` (or `launch-desktop.mjs`), or runs
a `tab-recap` binary with `launch daemon`. The compiled daemon's own command line SHALL also match the first form, so a version without
the second form still recognises it after a downgrade.

#### Scenario: A compiled daemon

- **WHEN** a process runs `/x/dist/tab-recap launch daemon`
- **THEN** its kind SHALL be `daemon`
