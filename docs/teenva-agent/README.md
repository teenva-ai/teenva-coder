# Teenva AI agent

Updated 12 December 2026.

This folder is the working brief for the Teenva coding agent. The editor is the host. The loop lives in [`../../teenva-agent`](../../teenva-agent).

## Read this first

Teenva already has the editor surface of a coding agent: chat, Ask / Edit / Agent, plan review, terminal tools, a browser, MCP, skills, subagents, checkpoints, an Agents window, and a cloud sandbox. The fork’s own provider setup is not, by itself, the agent.

The model Teenva ships points at `https://ai-api.teenvaai.in/api/v1/chat/completions` through the `customendpoint` vendor (`src/vs/workbench/contrib/chat/common/teenvaAi.ts`). That feeds the in-editor language-model chat path. The Agent Host path still runs `@microsoft/copilot-sdk` and only replaces the identity sentence with “Teenva AI SDK” (`src/vs/platform/agentHost/node/copilot/prompts/systemMessage.ts`).

What matters is owning the model path, the edit predictor, the repo index, the agent loop, and the place the agent runs. Swapping a chat-completions URL does not do that.

## Documents

| Doc | What it answers |
| --- | --- |
| [01-where-teenva-stands.md](01-where-teenva-stands.md) | What the fork implements today, and which runtime a Teenva model request hits. |
| [02-runtime-shape.md](02-runtime-shape.md) | How the runtime is split from the editor. |
| [03-product-target.md](03-product-target.md) | The product Teenva is building toward. |
| [04-feature-matrix.md](04-feature-matrix.md) | What the Teenva model path has, and what the Agent Host still owns. |
| [05-recommended-architecture.md](05-recommended-architecture.md) | Target shape: a Teenva agent runtime hosted by the editor. |
| [06-agent-loop-and-context.md](06-agent-loop-and-context.md) | Turn loop, compaction, retries, and context rules. |
| [07-tools-safety-and-modes.md](07-tools-safety-and-modes.md) | Tool set, plan/act gates, approvals, hooks, checkpoints. |
| [08-roadmap.md](08-roadmap.md) | Sequenced build plan. |
| [TASKS.md](TASKS.md) | What is done, what is next, and what waits. |
| [09-tool-surface.md](09-tool-surface.md) | The tool, subagent, hook, and git contracts the agent should see. |
| [10-agent-improvements.md](10-agent-improvements.md) | Extra behavior to add on top of the workbench tools. |
| [knowledge-rules.md](knowledge-rules.md) | Pointer to the backend knowledge pack: add-a-rule workflow and cards retirement. |

## The decision this brief supports

Build a **Teenva Agent Runtime** as a library the editor hosts. The same library can later run from a CLI and a worker. Keep the workbench as the UI: diffs, terminal, browser, approvals, Agents window. Stop treating “swap the chat-completions URL” as the agent.

Do that in this order:

1. One runtime, one transcript, one tool protocol, usable from the editor and later from a CLI.
2. A context pipeline (rules, skills, repo map, compaction) tuned per model.
3. A semantic index and a fast edit model. The Copilot UI does not give you those by changing an endpoint.
4. Isolated parallel runs (git worktrees, then cloud machines) once a single local agent is reliable.
5. An eval suite that fails the build when the agent gets worse.

Quality of the coding agent will track the runtime and the evals, not the number of settings screens.

## Implementation status

The live list is [TASKS.md](TASKS.md). The runtime and the chat-completions client are in [`../../teenva-agent`](../../teenva-agent). A Teenva AI chat loads the workspace map, rules, hooks, and a `/goal` checklist into that runtime. A checkpoint taken before the first edit can be restored from the chat request. The transcript stays. **Teenva AI: Probe Model** can ask the endpoint whether it answers and whether it accepts an image. It does not change `teenvaAi.ts`. The context window is still unmeasured.

Search accepts `kind: lexical` or `kind: semantic`. Semantic ranking runs when the index embedder is `teenva-hash-v1` and every chunk has a vector. The editor writes that index to `.teenva/search-index.json`, refreshes a file on save, and keeps at most 40 source files. A question that shares no term with the index falls back to lexical search. **Teenva AI: Search Index Status** shows the embedder. The vectors are a local hash of identifier terms, not a neural embedding model. Tab is a separate short completion on the ghost-text UI. It sends the prefix, the suffix, and the last minute of edits, and it fires `beforeTabFileRead` and `afterTabFileEdit`. It does not enter the agent loop. On the fixed where-is fixture, hashed search is 8/8 and literal search of the question is 0/8 ([evals/search-where-is.md](evals/search-where-is.md)). The Tab typing session is skipped until a built editor is available. Phase 6 adds a headless `teenva` CLI, a schedule gate for the MCP allowlist, and a cloud run that requires a review link and drops secret environment keys. Slack, GitHub, and a real cloud VM are still open. A second session cannot write the same root. `best_of_n` uses a separate worktree per attempt when the host can create one. The editor host does not create a git worktree yet. **Teenva AI: Steer Running Chat** queues a note for the next tool boundary. `remember` appends one fact to `.teenva/memories.md`.
