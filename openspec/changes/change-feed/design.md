# Design: the agent is told what changed in its session's ledger, at its next prompt

## Context

| Fact | Where |
| --- | --- |
| `harness-hooks` 0.4.0 decodes Claude's `UserPromptSubmit` as the neutral kind `prompt-submit` and encodes a context reply as `hookSpecificOutput.additionalContext` | `@stateforge-labs/harness-hooks` `adapters/claude/neutral.js`, `output.js` |
| The receiver resolves a hook's session to the followed lane, then to the scope target (`ScopeBook.targetOf`); an unfollowed session gets nothing | `src/adapters/hooks/receiver.ts` |
| At `SessionStart` of a new session herdr may not have reported it, so the lane is not yet followed under that id | `openspec/changes/hook-restore-fit/proposal.md` |
| A writer run stamps an added fact's `lastAt` and a closed one's `closedAt` with the run's instant; `firstAt` may be earlier (the turn's own time) | `packages/session-ledger/src/recap/domain/ops.ts` |
| A fact's task belongs to a session when the task's `sessions` holds the session's key; the restore reads the open and recently closed facts of those tasks | `packages/session-ledger/src/recap/application/engine.ts` (`restoreFactsOf`) |
| The scope-lane rows remember every session scope a pane held, also after it was released | `src/adapters/db/session-scopes.ts` |
| A hook context over 10 000 characters reaches the model as a preview; the restore is fitted to `HOOK_LIMITS.contextBytes` (9 000) | hook-restore-fit |
| The migration runner refuses a gap in the numbering | `packages/session-ledger-sqlite/src/migrate.ts` |

## Decisions

### D1. One cursor row per session, written by the hook

`feed_cursor(session PRIMARY KEY, since, restore, at)`. `since` is the instant of the session's last answered prompt; `restore` is
`pending` or `done`. The row is keyed by the session id alone so the `SessionStart` hook can write it before herdr reports the
session. A prompt of a session with no row creates it `done` and answers nothing (a session that began before the feed was on is not
restored, and has no past to feed). Rows older than 30 days are forgotten when a session starts.

### D2. The feed is a diff of the session's facts, not a log

The receiver builds the `AgentCaller` from what it knows (lane, scope target, session) and the feed reads the session's facts through
`FeedFacts`. It lists: facts closed since the cursor with a writer's reason (`done`, `wrong`, `superseded`, `answered`; a curator's
`merged` and `rewritten` are not news), and open facts whose `lastAt` is after the cursor, which is an addition or a rewording.
`lastAt` and not `firstAt`, because a run may add a fact whose turn is older than the cursor. Goal and Now notes are left out: they
are the state, not a change. Facts a delivered proposal applied are named by its verdict only. A verdict is delivered even when the
tool already returned it within its 45 s wait: that costs one line, and a call the agent's user interrupted would otherwise lose it.

### D3. Short ids from the one helper

The feed names facts with `shortIdsOf(ids, least)` of `src/recap/domain/short-ids.ts`, the helper the agent tools use: `#` and the
shortest prefix of a hash of the fact's id, of at least `AGENT_LIMITS.shortIdHex` hex digits, that no other fact of the session
shares. Computed over all of the session's facts, open and closed.

### D4. Cap and shape

`feedTextOf(items, budget)` renders a head line and one line per item (verdicts first, then the facts by time), each clipped, and
reserves room for a last line counting what is left out. `HOOK_LIMITS.feedBytes = 1500`. No item gives `null`, and the receiver
answers nothing.

### D5. The restore waits for the first prompt

`SessionStart` of source `startup`, `clear` or `resume` only marks the cursor `pending`; `compact` stays the compaction restore's.
The first prompt of a `pending` session answers `FeedRestore.restored` instead of the feed and moves the cursor to now: the restore
stands for everything before it. The restore is the session's own facts when it has any (a resume), else the facts of the most
recent session scope the pane held before (`PaneScopes`, from the scope-lane rows), rendered and fitted exactly as the compaction
restore. `TAB_RECAP_HOOKS_RESTORE=off` leaves it out. With session scopes off the scope is the tab and the key the pane, so the
session's own facts are the pane's.

### D6. The setting

`TAB_RECAP_HOOKS_FEED` is a slot key read at each hook (no restart). Unset, it follows `TAB_RECAP_AGENT_TOOLS`, so the feed and the
tools it reports on come on together. The `Proposals` port is optional on the slot context: without it the feed has no verdicts.

### D7. The migration number

The change takes the next number after change 2's `024-proposals`. A branch built before the join numbers it 24 so the runner
accepts it; the join renumbers it 25.

## Risks

- The feed adds a line to every prompt when the writer is busy; the byte cap and the `lastAt` rule bound it, and `TAB_RECAP_HOOKS_FEED=off`
  stops it. Change 4 measures whether agents act on it.
- A prompt is held while the hook answers; the layer's 1 500 ms timeout (`HOOK_LIMITS.layerMs`) applies, and every read is a few
  indexed queries.
- Rows for sessions the daemon never follows (an agent run outside herdr) are written by their `SessionStart`; they are small and
  forgotten after 30 days.
- A restore for a resumed session repeats notes the resumed transcript already holds; it is bounded by the 9 000-byte fit and comes once.

## Hand-written pieces kept

None added: the cursor table uses the repository's Drizzle builders and `writeTransaction`, and the hook install reuses the settings writer.
