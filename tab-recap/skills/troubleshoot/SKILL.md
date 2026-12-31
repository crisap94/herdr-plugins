---
name: troubleshoot
description: Explains each refusal and error text of the tab-recap tools and tells how to fix it. Use when a recap tool returns an error, a refusal or the text "tab-recap is not reachable". Use when the tools are missing from the session. Use when the user asks why tab-recap does not work.
---

# Troubleshoot the tab-recap tools

Find the text that the tool returned. Read what it means. Do the fix. Tell the user only what the user must do.

## Texts about the conversation

These texts come from every tool. The tools take no identity argument, so you cannot fix them with arguments.

| Text starts with | Meaning | Fix |
| --- | --- | --- |
| "tab-recap cannot tell which conversation this is" (`no-pane`) | Claude Code sent no session id and no pane id. | Start Claude Code in a herdr pane again. |
| "tab-recap follows no Claude Code lane that runs this conversation" (`not-a-lane`) | No lane that tab-recap follows runs this conversation. | Run Claude Code in a herdr pane. Do not run it in a plain terminal. |
| "tab-recap does not follow a conversation in this pane yet" (`not-followed`) | The lane has no session known to tab-recap. | Wait for the next turn. Then try again. |
| "This is not the conversation that runs in its pane" (`session-mismatch`) | This Claude Code started inside another one, or the pane has a newer session. | Use the tools in the main conversation of the pane. |
| "tab-recap cannot check which conversation you are in" (`no-session`) | Claude Code sent no session id. Reads work. Proposals do not. | Start a new Claude Code session. Use a Claude Code version that sets its session id. |
| "tab-recap could not read its notes just now" | A read of the notes failed. | Try again in a moment. Then check the daemon log. |
| "tab-recap has no tool called" | The tool name is wrong. | Use one of: `recap_open`, `recap_search`, `recap_propose_close`, `recap_propose_add`, `recap_proposals`. |

## Texts about proposals

| Text starts with | Meaning | Fix |
| --- | --- | --- |
| "No open note of this conversation has that id" (`unknown-fact`) | The id is wrong, or the note is closed. | Read the ids again with `recap_open` or `recap_search`. |
| "That note is closed already" (`fact-closed`) | Someone closed the note. | Do nothing. |
| "The notes of this conversation belong to more than one piece of work" (`task-ambiguous`) | tab-recap cannot tell where an add goes. | Close an existing note instead. |
| "tab-recap has no piece of work for this conversation yet" (`no-task`) | The first recap is not ready. | Try again after the next recap. |
| "tab-recap has not written the first recap of this conversation yet" (`no-recap-yet`) | Same cause. | Try again after the next recap. |
| "You have {{pending}} proposals waiting for an answer" (`too-many-pending`) | The pending limit is {{pending}}. | Call `recap_proposals`. Wait for the answers. |
| "You have had {{reviewsPerHour}} proposals reviewed in the last hour" (`too-many-reviews`) | The review limit is {{reviewsPerHour}} an hour. | Wait. Then propose again. |
| "This proposal had its {{rounds}} rounds" (`rounds`) | A chain has at most {{rounds}} rounds. | Start a new proposal only with new information. |
| "reply_to does not name a proposal of yours" (`unknown-reply`) | The `reply_to` id is wrong. | Read the ids with `recap_proposals`. |
| "A decision needs its reason in why" (`decision-needs-why`) | An add to `decisions` has no `why`. | Send `why` with the reason. |
| "The proposal review is off on this machine" (`review-off`) | The user turned the review off. This is final. | Do not propose again in this conversation. Tell the user once. |
| "recap_propose_close needs fact" or "recap_propose_add needs section" | A required argument is missing. | Send all required arguments. |
| "argument is longer than {{argumentChars}} characters" | A text is too long. | Shorten it. |

## Texts about the connection

| Text | Meaning | Fix |
| --- | --- | --- |
| "tab-recap is not reachable: the recap tools are off or the daemon is not running." | The relay cannot reach the daemon API socket (`api/api.sock`). | Ask the user to check the items below. |
| "tab-recap could not understand that request." or "tab-recap could not answer that request." | The daemon refused the request of the relay. | Ask the user to restart the daemon. Update the plugin if the error stays. |
| "tab-recap answered with something this relay does not understand." | The relay and the daemon have different versions. | Ask the user to restart the daemon, then to start a new Claude Code session. |
| A proposal returns `pending` | The review takes more than {{verdictWaitSeconds}} seconds. | Call `recap_proposals` later. |

## Checks for the user

1. Run `tab-recap mcp install --harness <claude|opencode|antigravity>` (default: `claude`) and start a new session in that harness.
   - **Claude Code:** run `claude mcp list`; the line `tab-recap` must end with `Connected`.
   - **OpenCode:** verify `mcp["tab-recap"]` in `~/.config/opencode/opencode.json` points to `agent-mcp-opencode.mjs`.
   - **Antigravity:** verify `mcpServers["tab-recap"]` in `~/.gemini/config/mcp_config.json` points to `agent-mcp-antigravity.mjs`.
   - Note: OpenCode and Antigravity do not yet pass a session id env var to MCP child processes, so reads work immediately while write proposals require a verified session id.
2. Open `config.env` in the config folder of the plugin. Run `herdr plugin config-dir tab-recap` to print the folder.
3. The key `{{agentToolsKey}}` must be `on`. Restart the daemon after a change.
4. The key `{{reviewByKey}}` must not be `off`. Empty means the model job of the curator. The keys `{{reviewModelKey}}` and `{{reviewEffortKey}}` set its model and effort.
5. The key `{{feedKey}}` controls the change lines in the prompt. The key `{{restoreKey}}` controls the restore of the notes after a /clear or a resume. `off` turns each off.
6. Read `daemon.log` in the state folder of the plugin. `tab-recap-desktop status` prints the folder in herdr-app.
   `herdr plugin action invoke tab-recap.status` prints it in the herdr terminal UI. It needs a running herdr server, so with
   herdr-app only it returns `server_not_running`.

## Skills are missing

The skills `/tab-recap:working-memory`, `/tab-recap:checkpoint`, `/tab-recap:catch-up` and `/tab-recap:troubleshoot` need Claude Code 2.1.331 or newer. They are a beta feature. They do not work in `claude -p`. The daemon serves them while `{{agentToolsKey}}` is `on`. If `/skills` does not list them, check the key, restart the daemon and restart Claude Code.

Claude Code asks for the skills one time, when it starts the tab-recap relay. A relay that started before an upgrade keeps the old code. `/reload-plugins` and `/reload-skills` do not start the relay again, because tab-recap is a user-scope MCP server. After an upgrade, tell the user to quit Claude Code and start it again. `claude --continue` keeps the conversation.
