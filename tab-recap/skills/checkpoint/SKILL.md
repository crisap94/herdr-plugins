---
name: checkpoint
description: Brings the tab-recap notes up to date before the user clears or compacts the conversation, or takes a break. Use only when the user types /tab-recap:checkpoint or asks for a checkpoint of the notes. It proposes closes for finished work and adds for missing decisions and next steps, then reports the answers.
---

# Checkpoint of the tab-recap notes

The user wants the notes to match the work before a /clear, a /compact or a break.
Use the rules of the skill `working-memory`.

## Steps

1. Call `recap_open`.
2. Compare the notes with the recent turns of this conversation.
3. List each open note that the work finished, answered or made wrong or old.
4. List each decision, next step or link that the notes do not show.
5. For each item in step 3, call `recap_propose_close`. Give the evidence in `argument`.
6. For each item in step 4, call `recap_propose_add`. A decision needs `why`.
7. Call `recap_proposals`. Read the answers.
8. Tell the user the result. Use the format below.

## Limits

- Send at most {{pending}} proposals. Each proposal over this limit gets the refusal `too-many-pending`.
- Send only the changes that matter. Ten small proposals are worse than three clear ones.
- Do not propose to close a Needs note that waits for the user, unless the user already gave the answer.
- If a call returns `pending`, tell the user the proposal still waits.

## Report format

Write a short list. One line for each proposal.

- accepted: what changed.
- rejected: the reason of tab-recap.
- asked: the question. Ask the user if you cannot answer it.

If nothing needs a change, say that the notes are current. Do not send a proposal.

Do not say that a note is closed or added until tab-recap accepts the proposal.
