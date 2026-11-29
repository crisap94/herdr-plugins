# claude-code

The Claude Code host of the session ledger: a plain Claude Code session driven by hooks, no herdr.

The host reaches the engine through the `@stateforge-labs/session-ledger` root export and the workspace packages `session-ledger-sqlite`,
`recap-view` and `workplaces-git`; it names no tab-recap file and no relative path outside its folder. It builds its own Claude writer
on `@stateforge-labs/harness-adapters/runtime`. The boundary rules are in `rules/`.
