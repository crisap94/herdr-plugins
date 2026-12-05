# Proposal: the change feed does not call an old note new

## Why

The change feed told the agent "new done note" or "new need" for each open fact with a `lastAt` after the cursor. The writer also sets
`lastAt` when it rewords an old fact. The agent then read a reworded note as a new one. A live run showed it.

## What changes

- A fact whose `firstAt` is after the cursor is told as new, as before.
- An open fact whose `firstAt` is at or before the cursor, and whose `lastAt` is after it, is told as updated: `- updated need #id: text`.
- The ledger does not record whether the text of an update differs from the old text. An update with the same text is therefore told too.

## Out of scope

- Closed facts, verdicts, the byte cap and the restore: they do not change.
- A ledger field that records a text change.

## Changelog label

`changelog::fixed`.
