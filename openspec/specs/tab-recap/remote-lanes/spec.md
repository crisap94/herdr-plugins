# tab-recap/remote-lanes Specification

## Purpose

The laptop view of herdr-app shows the recap of lanes that run on another machine. The daemon of that machine writes the recap.
The laptop daemon only reads it and never makes its own.

## Requirements

### Requirement: A lane id with a machine prefix is a remote lane

A lane whose terminal id is `<machine>/<id>` SHALL be a remote lane. One parser and one domain type SHALL decide this. The
machine part SHALL end at the last slash.

#### Scenario: The id has a machine prefix

- **WHEN** herdr-core lists the terminal `build-box/t22`
- **THEN** the lane is a remote lane of the machine `build-box` with the terminal `t22`

#### Scenario: The id has no machine prefix

- **WHEN** herdr-core lists the terminal `t22`
- **THEN** the lane is a local lane

### Requirement: The daemon never works on a remote lane

For a remote lane the daemon SHALL do none of these work items:

- a session lookup by pid
- a transcript read
- a screen read
- a recap job or a curator run
- an autocompact check
- a compaction or a handoff

A hook or an agent tool SHALL never resolve its caller to a remote lane. The remote lane SHALL still appear in the lanes of its tab, with the status that herdr-core reports.

#### Scenario: A remote pid matches a local Claude session

- **WHEN** a remote lane has the same pid as a local Claude process that has a session file
- **THEN** the remote lane gets no session and no row in the lane table, and no job runs for it

#### Scenario: The status of a remote lane changes

- **WHEN** herdr-core reports a new status for a remote lane
- **THEN** the daemon makes no frame for its board and runs no job, and the published document shows the new status

#### Scenario: A screen read or a prompt names a remote lane

- **WHEN** code asks the fleet to read the screen of a remote lane or to prompt it
- **THEN** the fleet answers `unknown` and sends nothing to herdr-core

### Requirement: The daemon reads the remote recap through the herdr-core link

For each machine that has remote lanes on a shown tab, the daemon SHALL read `index.json` in the remote folder. The folder is
the setting `TAB_RECAP_REMOTE_GUI_DIR`, relative to the home of the remote machine. Its default is
`.local/state/herdr/plugins/tab-recap/desktop/gui`. The daemon SHALL read `<tab>.json` only for a tab whose remote `at`
changed since the last read.

#### Scenario: The remote `at` did not change

- **WHEN** a read of the index shows the same `at` for a tab as the last good read
- **THEN** the daemon does not read the file of that tab

### Requirement: A remote read uses `file.read` with `on`

Every request SHALL be `file.read` with the parameter `on` set to the machine. A reply with more lines than the page SHALL be
read page by page.

#### Scenario: The request names the machine

- **WHEN** the daemon reads a remote file
- **THEN** the request carries `on` with the machine name, and it does not carry `machine`

### Requirement: Reads start on a status change and on a timer

A status change of a remote lane SHALL start a read for its machine. A timer of 60 seconds SHALL start a read for each machine
that has a remote lane on a shown tab. At most one read SHALL be in flight for a machine, and each read SHALL end at a timeout.

#### Scenario: Two triggers come while a read is in flight

- **WHEN** a second trigger arrives for a machine while its read runs
- **THEN** no second read starts, and one more read runs after the first ends

#### Scenario: A read does not answer

- **WHEN** a read does not answer before the timeout
- **THEN** the read ends, the machine counts as unreadable and the last good document stays

### Requirement: The daemon ignores a document that does not parse

The daemon SHALL parse the remote index with the index parser and the remote tab with the version 2 tab parser. A document
that does not parse SHALL be ignored and SHALL be logged once.

#### Scenario: The remote tab file is damaged

- **WHEN** the file of a tab does not parse
- **THEN** the daemon keeps the last good document, logs one line and adds the unreadable warning

### Requirement: The published document merges the remote recap

The files and the API SHALL serve the same merged document. A remote lane in the document SHALL have `pane` set to
`<machine>/<id>` and the field `machine` set to the machine name. A local lane SHALL have no `machine` or a null one. The
document version SHALL stay 2.

#### Scenario: A remote lane in the document

- **WHEN** the daemon publishes a tab with the remote lane `build-box/t22`
- **THEN** that lane has `pane` `build-box/t22` and `machine` `build-box`, and the document version is 2

### Requirement: A tab of only remote lanes shows the remote document

When every lane of a tab is remote on one machine, the daemon SHALL take the remote document as it is for these fields:

- tasks, groups, breaks and cuts
- session and claudeRecaps
- recapAt, writing and error

The index row SHALL then take the headline, needs and waitingSince of the remote row.

#### Scenario: Only remote lanes

- **WHEN** a tab has one lane `build-box/t30` and no local lane
- **THEN** the document shows the tasks of the remote document unchanged and the lane `build-box/t30` with `machine` `build-box`

#### Scenario: Only remote lanes, index row

- **WHEN** a tab has only remote lanes of one machine
- **THEN** its index row has the headline, needs and waitingSince of the remote row

### Requirement: A tab of local and remote lanes shows both

When a tab has local and remote lanes, the daemon SHALL put the remote tasks and groups after the local ones. Their ids SHALL
start with `<machine>/`. The value of `recapAt` SHALL be the newer one. The value of `writing` SHALL be `writing` when any
side writes.

#### Scenario: Local and remote lanes

- **WHEN** a tab has the local lane `t1` and the remote lane `build-box/t22`
- **THEN** the local lane comes first, the remote tasks come after the local tasks with the prefix `build-box/`, and the local tasks do not change

### Requirement: An unreadable machine keeps its last document and adds one warning

When the daemon cannot read a machine, it SHALL keep the last good document. It SHALL add one warning to the `warnings` of
each affected tab. The warning SHALL name the machine and the age of the data. The daemon SHALL NOT invent a recap.

#### Scenario: The machine stops answering

- **WHEN** the remote index cannot be read
- **THEN** the tab keeps the last good remote tasks and shows one warning with the machine name and the age, however many reads fail

#### Scenario: The machine answers again

- **WHEN** a read succeeds after failures
- **THEN** the warning goes away

### Requirement: The mod draws the machine of a remote lane

The mod SHALL draw a small tag with the machine name on a lane that has `machine`. It SHALL use the existing design tokens. It
SHALL draw no tag on a lane without `machine`.

#### Scenario: A remote lane in the brief

- **WHEN** the brief of a tab shows a lane with `machine` `build-box`
- **THEN** the lane card shows the tag `build-box`, and the other lane cards show no tag
