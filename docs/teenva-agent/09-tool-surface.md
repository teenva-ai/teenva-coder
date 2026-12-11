# Teenva agent tool surface

The contract the model should see. A bare JSON schema is not enough. Each description is operating policy.

## Always-on coding tools

| Tool | What the model is told |
| --- | --- |
| `read_files` | Read text with line ranges. Cap the result. Prefer this over `cat`, `head`, and `tail`. Images are refused while vision is off, and the bytes are not returned. |
| `search` | Search the workspace. Results are capped. Prefer this over shell `grep`, `rg`, and `find`. |
| `edit` | Exact string replace. The edit fails if the old text matches zero or many times. |
| `delete_file` | Delete one file. Always requires approval. |
| `run_terminal` | Run one program. Do not use it to read, search, or write files. Not available in plan mode. |
| `ask_user` | A structured question with an id and at least two options. Do not invent the answer. |
| `todo_write` | A session checklist. Not a substitute for doing the work. |
| `load_skill` | Load a skill by name. User-invoked skills fail unless the user typed `/name`. |
| `finish` | End the run. Refused while diagnostics are dirty, while a goal check fails, or while a named file was never written and does not exist. |
| `task` | A child that does not see this conversation. `explore` reads and searches for at most 8 turns. `review` returns a findings table. |
| `resume_task` / `interrupt_task` | Continue or stop a child by id. |
| `best_of_n` | Two or three attempts, each in its own worktree. Refuses when the host cannot create one. |
| `remember` | Append one durable fact to `.teenva/memories.md`. Cap 200 lines. |

Independent reads and searches may run together. Writes stay ordered.

Search and file tools exist so the model stops improvising shell pipelines. A model that dumps a huge log blows its own context. A model that reads a line range does not.

## Modes

The user picks Ask, Plan, Agent, or Debug. The model does not switch itself. Plan ends with `present_plan` and waits. Debug requires a hypothesis and the removal of every `TEENVA_DEBUG` marker before `finish`.

The description is part of the feature. A mode picker the model never reads is not a mode.

## Subagents

`task` starts a child. The child does not see the parent’s conversation. The parent writes a self-contained prompt. The parent gets one result back.

| Profile | Role |
| --- | --- |
| `explore` | Wide search. Read and search only. |
| `review` | One review. Output is severity, `file:line`, and finding. |

Controls:

- **Model override** from a fixed allowlist. An unknown id returns the list.
- **Resume** by id.
- **Interrupt** before the next tool.
- **Background** returns an id immediately.

Custom agents should be markdown files:

- Project: `.teenva/agents/*.md`
- User: `~/.teenva/agents/*.md`

Front matter is a name and a description. The description is how the parent decides to delegate. The body is the child’s system prompt.

## Goals and loops

`/goal` arms a checklist. The goal stays active until every check matches the workspace. A summary is not completion. Recurring work is not a goal.

A scheduled run is a separate command. It refuses to start when a requested MCP server is missing from the environment allowlist. Re-subscribing a timer should replace the old subscription explicitly, not silently no-op.

## Hooks

Project hooks live under `.teenva/hooks`. A hook may allow, block, or inject context. A required tool-call hook fails closed. Other hooks fail open.

| Group | Events |
| --- | --- |
| Session | `agent_start`, `agent_end`, `agent_abort`, `agent_error` |
| Tools | `tool_call`, `tool_result` |
| Subagents | `subagentStart`, `subagentStop` |
| Files | `beforeReadFile`, `afterFileEdit` |
| Prompt and context | `prompt_submit`, `pre_compact` |
| Tab | `beforeTabFileRead`, `afterTabFileEdit` |

Tab has its own hooks because inline completion is a second model, not a side effect of chat.

## Browser

When the host exposes a browser:

- Actions use an accessibility snapshot and element refs.
- Screenshots are for looking, not for inventing click coordinates.
- Input that could land in the editor is denied.
- Screenshot results stay hidden while `vision` is false.

Computer use on a model that cannot see is not part of the product.

## Git

The GitHub tools are `git_status`, `diff_stat`, `create_pull_request`, and `failing_checks`. Each result is capped at 8,000 characters and labeled `Forge: github`. `diff_stat` is a stat, not a full patch. `create_pull_request` asks for approval, passes the title and body as arguments, and does not push. Stacks, reviewers, and attachment upload are not part of this set.

## What this surface is for

1. **Context is a budget.** Capped reads and search, cached large results, and explore subagents keep the parent transcript small.
2. **The schema is the policy.** Plan rules, approval, and “do not cat the file” are written on the tool.
3. **Specialists are files.** Review and custom agents are prompts with an id.
4. **Waiting is event-driven.** Background work should wake the model. The model should not sit in a sleep loop. Shell notify on a regex is still open.
5. **Risky work is isolated.** Best-of-N gets a worktree. Cloud gets a VM, a branch, and a review link, and only when asked.
6. **`/shell` is literal.** When the user names the command, the runtime runs that text and does not rewrite it.
