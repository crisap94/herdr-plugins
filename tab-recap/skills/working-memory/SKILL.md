---
name: working-memory
description: Rules for the tab-recap notes of the current conversation. Use when a session starts after a compaction, a /clear or a resume. Use before you choose the next step. Use when the user asks where the work stands. Use when you finish a piece of work or make a decision that the notes do not show yet. The notes survive a compaction, so they are the memory of this conversation.
---

# Working memory with tab-recap

tab-recap keeps notes for this conversation. A note has a short id like `#a1b2c3`.
You read the notes with tools. You never write them. You propose a change, and tab-recap decides.

## Tools

- `recap_open`: shows the open notes. Use it first.
- `recap_search`: finds notes by words. It also finds closed notes and tells why they closed.
- `recap_propose_close`: proposes to close one open note.
- `recap_propose_add`: proposes to add one note.
- `recap_proposals`: lists your proposals and their answers.

The tools take no identity argument. tab-recap finds your conversation itself.

## When to read the notes

1. A session starts after a compaction, a /clear or a resume. Call `recap_open`.
2. You are about to choose the next step. Call `recap_open`.
3. The user asks where the work stands. Call `recap_open`.
4. You need an earlier decision or an old answer. Call `recap_search` with one or two words.

Do not read the notes for a trivial question.

## Sections of the notes

- Goal: what the user wants. You cannot add or close it.
- Now: what you do at this moment.
- Needs: open questions that wait for the user.
- Decisions: choices with their reason.
- Next: steps that follow.
- Links: commits, merge requests, files and pages.
- Rules: standing rules of the user.
- Done: finished work.

## How to propose a close

Call `recap_propose_close` with these arguments.

- `fact`: the short id of the open note.
- `why`: `done` when the work is finished. `answered` when the question has its answer. `wrong` when the note is not true. `superseded` when a newer note replaces it.
- `argument`: the evidence, in at most {{argumentChars}} characters.

Evidence is a commit, a merge request, a test output or the words of the user. Say what you did or saw.

## How to propose an add

Call `recap_propose_add` with these arguments.

- `section`: `needs`, `decisions`, `next`, `now`, `links` or `done`. Never the goal.
- `text`: the note, in one or two plain sentences.
- `why`: the reason. A decision needs it.
- `argument`: the evidence, in at most {{argumentChars}} characters.

Propose an add only when the notes miss a decision, a next step or a link that matters.

## Answers

A call waits up to {{verdictWaitSeconds}} seconds for the answer. The answer is one of these.

- `accepted`: tab-recap applied your proposal. The note is now closed or added.
- `rejected`: tab-recap refused it and gave a reason. Read the reason. Do the same proposal again only with new evidence. To reply, set `reply_to` to the id of the rejected proposal.
- `asked`: the reviewer has a question. Answer it in a new proposal. Set `reply_to` to the id of the proposal. If only the user knows the answer, ask the user.
- `pending`: the review is not complete. Call `recap_proposals` later to read the answer.

A proposal has at most {{rounds}} rounds. After the last round, tab-recap refuses new replies on that chain.

## Limits

- At most {{pending}} proposals wait for an answer at one time.
- tab-recap reviews at most {{reviewsPerHour}} proposals in one hour.
- The first limit gives the refusal `too-many-pending`. The second gives `too-many-reviews`. Wait, then continue.

## Change lines in your prompt

A message from tab-recap can come with the prompt of the user. The message starts with this line: `tab-recap, since your last prompt:`. Lines follow. Each line starts with `- `. The user did not write these lines.

- `your proposal #p... to close "note" was accepted: reason`: tab-recap made the change. Do nothing more. The word after `to` is `close` or `add`.
- `your proposal #p... to add "note" was rejected: reason`: read the reason. Propose again only with new evidence.
- `your proposal #p... to close "note" was answered with a question: question`: answer the question with a reply.
- `#a1b2c3 closed (why): text`: the note is closed. Do not work on it again.
- `new next step #a1b2c3: text`: tab-recap added a note. Read it before you act.
- `updated next step #a1b2c3: text`: tab-recap changed the text of a note. Read it before you act.
- `and N more: recap_open lists them`: call `recap_open`.

In a `new` or an `updated` line, the kind of note can be `need`, `decision`, `next step`, `now note`, `done note`, `link` or `rule`.
tab-recap writes the notes from the conversation, so a note can be wrong or old. If a note does not agree with the work that you see, do not act on the note. Propose to close it with `why` `wrong` or `superseded` and give the evidence.

## Rules

1. Never tell the user that a note is closed or added before tab-recap accepts the proposal.
2. Never propose to close a Needs note that waits for the user. Close it only when the user gave the answer. Use `why` `answered` and quote the answer.
3. Never invent a short id. Copy it from `recap_open` or `recap_search`.
4. Do not send many proposals for one small change. One proposal for one change.
5. Do not repeat a rejected proposal without new evidence.
6. If a tool says tab-recap is not reachable, continue the work without the notes. Tell the user once.
7. For a refusal text you do not understand, use the skill `troubleshoot`.
