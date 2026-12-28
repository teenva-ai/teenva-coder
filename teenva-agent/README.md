# @teenva/agent

Headless Teenva agent runtime. The VS Code fork hosts it. This package does not import `vscode`.

A session of messages outlives one model call. Tools are data plus an executor. Plan mode blocks mutating shell commands before they run. When the transcript nears the window, the same model writes a structured summary, a recent tail stays verbatim, and the full transcript is kept in `.teenva/sessions`.

## Run the tests

```bash
cd teenva-agent
npm test
npm run teenva -- run --message "Say hello" --root .
```

The agent changes files only inside `--root`. `--allow-dir <folder>` allows one more folder and can be given more than once. Checkpoints do not cover that folder, so changes there cannot be undone.

`teenva schedule` refuses a run whose MCP servers are missing from `--allow` or `TEENVA_MCP_ALLOW`. `teenva cloud` requires `--review-url` and omits secret-shaped environment keys from the worker environment. Set `TEENVA_API_URL` when the command should call the model. The tests pass a stub model and do not call the network.

The tests use a stub model and an in-memory workspace. They cover the runtime checklist in `docs/teenva-agent/07-tools-safety-and-modes.md` and the Phase 1 items from `docs/teenva-agent/10-agent-improvements.md`:

- plan mode rejects `rm` and `bash -c "rm …"` without touching the host
- the 5th identical `read_files` stops the run
- three output-limit nudges, then stop
- two retryable provider errors, then success
- overflow asks the model for a structured summary, keeps the latest user message, and stops if a smaller tail still does not fit
- a non-unique edit does not write
- `finish` refuses a file that was never written
- debug `finish` refuses a tree that still contains `TEENVA_DEBUG`
- checkpoint restore rolls files back and leaves the transcript
- a restore list drops paths outside the workspace and does not take the transcript as input
- `finish` is blocked while diagnostics are dirty
- image reads return no bytes when `vision` is false
- `userInvokedOnly` skills load only after the user invokes them
- `explore` and `review` subagents do not see the parent transcript
- `/shell` runs the rest of the message as the command
- allowlisted commands (`npm test`, `git status`, `tsc`) run without a card; other commands, deletes, and `ask_user` wait on `approve`
- a hook can allow, block, or inject context; a required `tool_call` hook fails closed
- `finish` stays refused while a goal checklist does not match the workspace
- tool output replaces `api_key`, `secret`, `token`, and `password` assignments with `[redacted]`
- a question stays on lexical search until the index embedder is `teenva-hash-v1` and every chunk has a vector
- a trusted index ranks a question by hashed-vector similarity among chunks that share a term, after folding a trailing inflection; a miss falls back to `host.search`; a literal query stays on `host.search`
- the where-is fixture scores hashed top-1 at 8/8 and a literal search of the question at 0/8
- a second session cannot write a root that another session holds
- `best_of_n` runs each attempt on `createWorktree` and does not write the parent tree
- `task` with profile `edit` runs in a `createWorktree` checkout (foreground, agent/debug mode, `TEENVA_EDIT_SUBAGENTS=0` turns it off), returns summary, patch, files and check result, and `apply_task_patch` writes it back only if no file changed in the parent since the checkout
- `interrupt_task` stops a background subagent before its next tool, and `resume_task` continues that child without the parent transcript
- a steered note is delivered after the current tool
- `remember` appends one fact to `.teenva/memories.md` and rejects a todo line. Signed-in Coder syncs that cache with `/api/v1/coder-memories` by default; `TEENVA_MEMORY_SYNC=0` keeps the local file only
- Tab builds a prompt from the prefix, the suffix, and edits in the last 60 seconds, and the completion request sends no tools
- GitHub forge tools `git_status`, `diff_stat`, and `failing_checks` are read-only and capped; `create_pull_request` asks for approval, passes the title as one argument, and does not push

Changing `src/prompt.ts` or `src/tool-definitions.ts` fails the snapshot test until `test/fixtures/` is updated on purpose.

## Call it

```typescript
import { runAgent, type AgentModel, type TeenvaHost } from '@teenva/agent';

const result = await runAgent({
  model,          // AgentModel.complete
  host,           // TeenvaHost: files, search, terminal, checkpoint, diagnostics
  profile: {
    id: 'teenva-ai',
    vision: false,
    maxInputTokens: 128_000,
    maxOutputTokens: 16_000,
  },
  mode: 'agent',
  userMessage: 'Add a resume test for the session store.',
});
```

`result.stopReason` is why the run ended (`finish`, `plan`, `loop_detected`, `output_limit`, `mistake_limit`, and the rest). `result.messages` is the transcript. `result.checkpointId` is the snapshot taken before the first edit or command.

Pass `rules`, `repoMap`, `skills`, and `globRules` from the editor. `assembleContext` builds them from a workspace listing plus `AGENTS.md`, `~/.teenva/rules.md`, and `.teenva/rules`. A tool result longer than 8 KB is stored on the run; the transcript keeps the preview and `read_cached_output` returns the rest.

Pass `hook` for team policy and `goal` for a checklist that `finish` cannot clear until the named files match. `goalFromPrompt` reads a `/goal` message with `check: path contains text` lines. `probeModel` asks the endpoint one short question and one image; it does not choose a context window and does not write provider settings.

Pass `searchIndex` from `searchIndexFromStored`. `trustworthy` is set only for `teenva-hash-v1` vectors. `upsertStoredFile` replaces one path and `serializeStoredIndex` writes `.teenva/search-index.json`. A question with no shared term falls back to lexical search. Hook events include `beforeTabFileRead` and `afterTabFileEdit`, which the editor's code suggestions use.

## Editor

When the selected model is Teenva AI (`customendpoint`, id `teenva-ai`), the default chat participant calls `runAgent` with `createChatCompletionsModel`. The host is `extensions/teenva-agent/src/extension/teenvaAgent/teenvaChatRuntime.ts`. File writes and deletes are reported through the chat external-edit diff. The runtime decides which actions need a card; the chat approval carousel renders that decision. Hooks load from `.teenva/hooks` and `.teenva/hooks.json`. The editor builds a hashed embedding index, writes `.teenva/search-index.json`, and passes that index into `runAgent`. Code suggestions while typing come from the editor's suggestion engines and do not call `runAgent`. Other models still use the Copilot participant. `systemMessage.ts` and `teenvaAi.ts` are unchanged.
