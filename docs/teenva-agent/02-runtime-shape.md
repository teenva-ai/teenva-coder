# Runtime shape

The editor is a host. The agent is a library. The same engine should run the chat panel, the CLI, scheduled jobs, and a later worker. The workbench renders events. It does not own the loop.

## Package split

| Piece | Job |
| --- | --- |
| `teenva-agent` turn loop | Model calls, tool calls, retries, hooks. No `vscode` import. |
| Session state | Transcript, mistake counter, loop detector, message builder, tool-result cache. |
| Model adapters | Teenva endpoint, OpenAI-compatible, Anthropic, Ollama. |
| Host adapter | Approvals, editor diffs, workspace paths, diagnostics. Lives in the Copilot extension’s `teenvaAgent` folder. |
| CLI | Same runtime, no editor. |

Session state must outlive a single model call:

- transcript
- consecutive failures
- identical tool calls
- the exact messages sent to the provider
- large tool outputs, with a short preview in the transcript
- hooks

Each user run constructs a fresh loop over that session. A failed call can be retried, and a later turn can compact history without rebuilding the world.

## The turn loop

The failure policy is code, and it is tested without launching the editor:

- Transient provider errors (rate limit, 5xx, network) retry up to 3 times, backoff from 1s to 15s. Auth errors and context-overflow errors are not retried as if they were blips.
- If the model hits its output-token limit before a usable tool call, the runtime retries up to 3 times and appends a nudge: be concise, one small step, write large files across multiple calls. The counter resets when a turn makes progress.
- A content-filter empty turn fails immediately.
- Tools declare timeouts. Reads may retry once. Shell commands are not blindly retried.
- Hooks can block a call. Plan mode rejects mutating shell commands even if the model asks.

## Default tools

Keep the model’s tool list short.

| Tool | Behavior |
| --- | --- |
| `read_files` | Many files in one call. Line ranges. Cap the lines and the bytes. Images only when vision is on. Binary and huge files refused with a clear error. |
| `search` | One search tool. Output capped. Lexical by default. Semantic only when the index is trustworthy. |
| `run_terminal` | One program. Failure returns output plus an error string. It does not throw the whole turn away. |
| `edit` | Exact replace. Zero or many matches leave the file unchanged. |
| `fetch` | Read a URL when the host has it. Browsing a live page is a host feature, not a tenth default tool. |
| `load_skill` | Load a skill on demand instead of stuffing every rule into the system prompt. |
| `ask_user` | Structured questions. |
| `finish` | The model must explicitly finish. A paragraph of prose is not “done.” |

The workbench exposes many more tools (Playwright, tasks, sessions). That is fine for a human-configured IDE. For the model, a large tool list lowers the chance it picks the right one. Expose a small core profile per model, and keep the long tail behind skills or explicit enablement.

## Plan mode

- The prompt says plan mode may read, search, and ask. It may not edit.
- The model stops after the plan. It must not switch itself to agent mode in the same turn.
- A command guard is the backstop. Mutating shell (`rm`, `sed -i`, redirects, installs, git writes) returns a tool error before approval. The prompt is not trusted.

## Context

- Before each turn, estimate input tokens. If the estimate crosses a ratio of the window, compact.
- Overflow recovery uses a deterministic summary. If the provider just said the prompt is too big, the fix must not depend on another successful model call.
- Provider-reported token counts from the previous request floor the character estimate.
- Recent tokens are preserved. A pre-compact hook can run first.
- Full tool output stays in a cache. The transcript keeps a preview.

The built-in model declares 128k input. Without compaction, a long session dies at the first overflow.

## Safety

Identical tool name plus canonical arguments increments a counter. The hook warns, then stops. This catches “read the same file forever” and “apply the same failed patch forever.”

Consecutive tool failures stop the run at a limit.

Approval asks the host before execution. Auto-approve is a host policy, not a missing check.

Checkpoints are snapshots taken before the first mutating tool. Restore rolls files back and leaves the transcript. Git remains the user’s real history.

## Hooks

Scripts under `.teenva/hooks` map to runtime events: start, end, abort, error, prompt submit, tool call, tool result, compact, file read, file edit, subagent start and stop, and Tab. A hook can inject context or block a tool. That is how a team adds “run the formatter after edits” or “refuse pushes” without forking the agent.

## Rules and skills

Always-on rules stay short. Skills load when the task matches. Workspace info (roots, remotes with credentials stripped) is a configuration block, not a dump of the tree.

Do not grow a second loop beside the runtime “for compatibility.” One event stream. The first milestone is one agent that edits the right file.
