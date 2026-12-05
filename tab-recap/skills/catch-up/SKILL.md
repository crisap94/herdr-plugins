---
name: catch-up
description: Tells the user where the work stands, from the tab-recap notes of this conversation. Use only when the user types /tab-recap:catch-up or asks for a catch-up. It reads the notes and changes nothing.
---

# Catch up from the tab-recap notes

This skill is read-only. Do not call `recap_propose_close` or `recap_propose_add`.

## Steps

1. Call `recap_open`.
2. If the notes are not enough, call `recap_search` with one or two words.
3. Tell the user the result in a few lines. Use the format below.

## Report format

- Goal: one sentence.
- Now: what the work is at this moment.
- Waits for you: each open Needs note with its short id. Write "nothing" if there is none.
- Next: the next step.

## Rules

- Use only what the notes say. Do not add facts from memory.
- Keep each line short. Do not copy the whole note list.
- If the answer says tab-recap has no open notes, say so. Do not guess the state of the work.
- If a tool says tab-recap is not reachable, tell the user. Use the skill `troubleshoot`.
