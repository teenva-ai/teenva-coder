# Recommended architecture

## Target

A Teenva agent is a long-running session in a library. The editor, a future CLI, and a future cloud worker are hosts. They send user text in and render events out. They do not contain the loop.

```text
Hosts (editor chat, Agents window, later CLI, later worker)
        |
        |  events: text, tool start, tool result, approval request,
        |          checkpoint, plan, usage, error
        v
Teenva Agent Runtime
        |
        +-- Session store (transcript, todos, mode, checkpoint id)
        +-- Context pipeline (rules, skills, repo map, compaction)
        +-- Model router (teenva-ai, OpenAI-compatible, Anthropic, Ollama)
        +-- Tool router (small profile per model + enabled extras)
        +-- Safety (approval, plan guard, loop detector, mistake limit)
        |
        v
Host capabilities
        file read/write in the workspace
        terminal
        web fetch
        browser (only if the host has one)
        MCP servers
        user questions
```

The editor keeps the UI it already has: the chat widget, editing session diffs, terminal tool parts, browser tools, model picker, and Agents window. The runtime replaces the part where “call the language model, then maybe call a tool” is hardcoded for a generic endpoint.

## Why a library, not another workbench contribution

`chatServiceImpl.ts` is the local loop today. It knows about VS Code services, entitlements, and session types. Putting Teenva policy there means every improvement is a patch on an upstream file that the next VS Code merge will fight.

The Teenva loop should be a testable object:

- TypeScript package, no `vscode` import.
- `run(session, userMessage, host)` returns an async event stream.
- Unit tests cover compaction, the plan guard, loop detection, and malformed tool arguments.
- The workbench contribution is an adapter of a few hundred lines: map events to chat progress, map approval requests to the existing confirmation service, map file edits to the editing session.

The Agent Host path (`@microsoft/copilot-sdk`) can stay for users who sign in with GitHub. New Teenva sessions should default to the Teenva runtime so the brand and the brain are the same thing. Keep the Copilot host as an optional backend, the way the fork already keeps Claude and Codex providers.

## Session

One session record:

| Field | Purpose |
| --- | --- |
| `id` | Stable across reloads |
| `workspaceRoots` | One or more folders |
| `mode` | `ask`, `plan`, `agent`, `debug` |
| `model` | Provider, id, window, vision, output cap |
| `messages` | User, assistant, tool calls, tool results |
| `todos` | The checklist the model maintains |
| `checkpoint` | Id of the last snapshot |
| `autoApprove` | Host policy: reads, writes, shell classes |
| `parentSessionId` | Set when this session is a side chat or a subagent |

Persist it as files under the workspace’s Teenva state directory, not only in VS Code storage, so a CLI can resume the same session later.

## Model router

The setup UI already offers four providers. The router is those four, with capabilities filled from a real probe when possible (a models list, or one tiny request), and from the record in `teenvaAi.ts` when not.

Per model, store:

- input window and output cap
- tool-calling style (`tool_calls` vs a text tool protocol for weak local models)
- vision
- which edit tool it follows (`apply_patch` vs search-replace)
- a short system-prompt overlay (identity, verbosity, “one step at a time” for small models)

`teenva-ai` today is fixed at 128k / 16k and no vision. The runtime must respect the output cap: large writes go through tools, and an output-limit finish triggers a concise-retry nudge. When the endpoint adds vision, flip the flag; do not hardcode blindness into the loop.

Do not send the Copilot SDK system prompt to the Teenva endpoint. That prompt assumes Copilot tools and Copilot guardrails. The Teenva runtime prompt is its own document, versioned in the repo, with a snapshot test so a casual edit cannot silently change agent behavior.

## Tool router

Ship five tools to every coding model:

1. `read_files`
2. `search`
3. `edit` (one implementation, two schemas if the model needs it)
4. `run_terminal`
5. `ask_user`

Plus three control tools:

6. `todo_write`
7. `load_skill`
8. `finish`

Enable by host capability, not by default:

- `fetch_url`
- `browser_*` (only the host’s existing Playwright tools, behind one router so the model sees `browser`, not twelve verbs, until evals show the model can handle the split)
- MCP tools, deferred: the model sees server names and pulls a tool schema when it needs it (the Agent Host tests already talk about tool-search deferral; keep that idea)

Ask mode gets `read_files`, `search`, `fetch_url`, `ask_user`. Plan mode adds read-only `run_terminal` and `finish` is replaced by `present_plan`. Debug mode adds the same tools as agent, with a prompt that requires a hypothesis and cleanup of temporary logs.

## Context pipeline

Assemble the prompt in a fixed order, and log the token estimate of each block:

1. Stable system prompt (identity, tool rules, safety).
2. Always-on rules (user rules, then workspace rules marked always).
3. A repo map from a full workspace scan: nested folder tree with file counts (noise dirs omitted), languages, manifests, and how to build and test from `AGENTS.md` / `.teenva/rules`. Large leaves collapse to counts so the prompt stays bounded.
4. Skills catalog (names and one-line descriptions only).
5. The compacted transcript.
6. The new user message, with mode stamped on it.
7. Tool definitions for the active profile.

Glob-scoped rules attach when a tool touches a matching file, appended to that tool result, not to every turn. “Agent decides” rules are skills.

Compaction runs at the start of the turn when the estimate crosses a ratio of the input window (start at 0.7). Preserve the last N tokens verbatim. Summarize the older span with the deterministic summarizer when the previous request overflowed. See [06-agent-loop-and-context.md](06-agent-loop-and-context.md).

## Safety placement

Approval, the plan-mode write block, loop detection, and the mistake limit are runtime hooks. The host displays the approval card using the existing confirmation UI. The host cannot “forget” the plan block by hiding a button, because the runtime refuses the tool call before the host is asked.

Snapshots: the runtime asks the host to checkpoint immediately before the first mutating tool of a run. The existing editing-session timeline is the UI.

## Subagents

A subagent is another session with `parentSessionId` set, a tighter tool profile, and a token budget. The parent’s `task` tool blocks or runs in parallel based on a flag. Results return as a tool result, not as a merged transcript. A mailbox between two agents is a later step, for when they must talk.

## Cloud and parallel work

Phase this after the local runtime passes evals:

- **Worktree host.** One session, one git worktree, the editor shows the diff. The fork already has worktree code on the Agent Host. Point it at a Teenva session.
- **Worker host.** A machine with the repo, the runtime, and no UI. It streams events back. It needs the same tool protocol, which is why the protocol cannot be “VS Code command IDs.”
- **Triggers.** Slack, GitHub, and cron call `run()`. They are not new agents.

## What stays in the fork as UI only

- Model picker and the Teenva setup command
- Chat rendering, diffs, terminal panels, browser panel
- MCP server management UI
- Skill and rule editors
- Agents window layout

## What should stop being the default brain

The sentence in `systemMessage.ts` that says “Teenva AI SDK” while the process is `@microsoft/copilot-sdk` will confuse every later change. Once the Teenva runtime can edit, test, and stop, default new chats to it. Leave the Copilot host available behind the session-type picker for people who want that backend.
