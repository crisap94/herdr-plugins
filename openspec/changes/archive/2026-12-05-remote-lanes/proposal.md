# Proposal: show the recap of lanes that run on another machine

## Why

herdr-core lists the terminals of every machine added with `hc machine`. It puts the machine name before the terminal id:
`build-box/t22`. Today the daemon on the laptop treats such a lane like a local lane. This causes two faults.

1. The daemon maps the pid of the terminal to a Claude session through the local Claude home. A pid of the other machine can
   match a local process. The lane then gets the wrong session.
2. The daemon reads a transcript, reads a screen and runs recap jobs and autocompact for the lane. All of these fail. The log
   shows lines such as `autocompact build-box/t22: ? % → skip no-context`.

Each machine runs its own tab-recap daemon. That daemon already writes a good recap of its own lanes. The laptop view must
show that recap and must not make its own.

## What changes

- A lane whose terminal id is `<machine>/<id>` is a **remote lane**. One parser and one domain type decide this.
- The roster keeps remote lanes apart. The daemon does no session lookup, transcript read, screen read, recap job, curator run,
  autocompact check, compaction or handoff for a remote lane. Hooks and agent tools never resolve a caller to it.
- A new port, `RemoteGui`, reads a file of another machine. Its adapter uses the herdr-core link: the JSON-RPC method
  `file.read` with the parameters `on` and `path`. A fake serves the tests.
- For each machine that has remote lanes on a shown tab, the daemon reads the remote `index.json`. It reads `<tab>.json` only
  when the remote `at` of the tab changed. A status change of a remote lane and a 60 second timer start a read. One read is in
  flight for each machine. Each read has a timeout.
- The daemon merges the remote recap into the document and the index row it publishes. Files and API show the same merged
  document.
- A lane in the document has a new optional field `machine`. The mod draws the machine name as a small tag on such a lane.
- The setting `TAB_RECAP_REMOTE_GUI_DIR` names the remote folder, relative to the home of the remote machine.

## Impact

A laptop user sees the recap of remote lanes in herdr-app, with the machine name on each remote lane. A tab that has only
remote lanes shows the recap of the remote daemon unchanged. A tab with local and remote lanes shows the local tasks first and
the remote tasks after them, under the machine prefix. When a machine does not answer, the view keeps the last recap and adds
one warning. The warning names the machine and the age of the data.

The log of the laptop daemon no longer shows autocompact lines for remote lanes.

## Out of scope

- Any write to the remote machine. The laptop view reads the remote recap and never changes it.
- Replies, answers, compaction or handoff from the laptop to a remote lane.
- A second daemon on the laptop for the remote machine, and any copy of the remote ledger.
- Version 3 of the tab document. The field `machine` is optional, so version 2 stays.
- Remote lanes in the terminal host (the herdr TUI).

## Changelog label

`changelog::added`: the laptop view shows lanes of other machines.
