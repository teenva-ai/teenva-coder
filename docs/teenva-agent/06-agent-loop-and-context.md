# Agent loop and context engineering

This is the behavior spec for the Teenva runtime. Names here are the spec. The implementation lives in `teenva-agent`.

## Loop

```text
run(session, userMessage):
  append userMessage to the transcript
  checkpointRequired = true
  consecutiveMistakes = 0
  identicalToolStreak = 0
  outputLimitStreak = 0

  repeat until finish or abort:
    messages = prepareTurn(session)          # compact, attach rules
    try:
      response = model.stream(messages, tools)
    catch error:
      if retryable(error) and retries < 3:
        backoff and continue
      if overflow(error):
        forceBasicCompaction(session)
        continue
      fail the run

    if response.hitOutputLimit and response has no complete tool call:
      outputLimitStreak += 1
      if outputLimitStreak > 3: fail
      append the concise-retry nudge
      continue
    outputLimitStreak = 0

    append assistant message
    if response has no tool calls:
      if mode is agent and the task is still open:
        append "call finish when you are done, or a tool if you are not"
        continue once
      return

    for toolCall in response.toolCalls:      # parallel when independent
      decision = beforeTool(session, toolCall)
      if decision is block:
        append tool error
        continue
      if tool mutates and checkpointRequired:
        host.checkpoint()
        checkpointRequired = false
      if decision is needsApproval:
        wait for host
      result = execute with timeout
      afterTool(session, toolCall, result)
      append tool result
      update mistake and loop counters

    if finish was called and it validates:
      return
```

### Retry classes

| Error | Action |
| --- | --- |
| HTTP 429, 408, 500, 502, 503, 504, connection reset | Retry, exponential backoff, cap 15s, max 3 |
| 401, 403 | Stop. Tell the user to fix the key. |
| Context length exceeded | Compact with the deterministic summarizer, then retry once |
| Content filter / empty filtered response | Stop. Ask the user to rephrase. |
| Output token limit with no tool call | Nudge and retry, max 3 consecutive |
| Tool timeout | Return a tool error to the model. Do not retry writes. Reads may retry once. |
| Tool returned a failure string | Give it to the model. Increment the mistake counter. |

### Stop conditions

Stop the run when any of these is true:

- The model calls `finish` and the host’s checker agrees (tests the model said it ran, or the user did not require tests).
- The user aborts.
- The same tool name and the same canonical JSON arguments repeat: warn on the 3rd, stop on the 5th. Canonical means object keys sorted, so `{b:1,a:2}` matches `{a:2,b:1}`.
- Consecutive tool failures reach 6.
- A wall-clock budget or a max-turn budget from the host is hit. Default max turns 40 for interactive, higher only when the user set a goal.

Tell the user which condition fired. A silent stop feels like a crash.

### Before finish: verify nudge and automatic review

The standalone runtime asks the same questions as the editor before it lets a run end (`finish-guard.ts`, `verification.ts`). When the model stops, or calls `finish`, after code edits with no passing check since, it gets the stop nudge (at most 2 per run); a stubborn model still ends. The harness counts these in `verifyNudges` on each task result and on the scorecard, so a harness run measures the same loop. Switch: `guards.verify` or `TEENVA_VERIFY_NUDGE=0`.

When more than N code files changed in the run (default 3), `finish` first starts the `review` subagent profile on the diff, once per run, and returns its findings table as the finish refusal; the next `finish` goes through. It is skipped when the model already ran a review on the current edits, for subagent runs, in plan and ask mode, when `guards.review` is false, and when the review fails or finds nothing. Switch: `guards.autoReviewFiles` or `TEENVA_AUTO_REVIEW_FILES` (0 turns it off). At 3 files or fewer the existing checklist nudge applies.

### Parallel tool calls

Allow parallel calls only among reads and searches. Writes and shell commands in one response run one at a time, in order. Batch reads inside one tool instead of five parallel read calls. Prefer that schema: `files: [{ path, start_line, end_line }]`.

### Steering

If the user sends a message mid-run:

- **Queue:** hold it and start it as the next run.
- **Steer:** at the next tool boundary, append it as a user message and let the model change course. Do not cancel a tool that has already started.

The editor only needs two buttons: queue the note, or deliver it at the next tool boundary.

## Prompt shape

Keep the stable prefix byte-stable so provider prompt caches work. Put volatile content (date, open file, git status) after the stable prefix, in the user message or a trailing system block.

Stable prefix:

- Identity: Teenva AI, a coding agent in this workspace. One short paragraph. Do not claim to be Copilot.
- Tool rules: read before edit, search before guessing a path, edits go through the edit tool, never through shell redirection, finish only when the request is satisfied.
- Safety: do not exfiltrate secrets, do not bypass the plan guard, refusal of a tool is final for that call.
- Mode contract for the active mode (see [07-tools-safety-and-modes.md](07-tools-safety-and-modes.md)).

Volatile suffix:

- Workspace roots and a full-scan repo map (nested tree with file counts; truncated to a prompt budget).
- Always-on rules.
- Skill catalog.
- Transcript.

Stamp every user message:

```text
<user_input mode="plan">
...text...
</user_input>
```

When the mode changes, add a one-line notice so the model does not keep obeying the old mode. Models otherwise keep acting as if they were still allowed to edit.

## Compaction

```text
prepareTurn:
  estimate = characters / 2, including tool-call arguments
  if estimate > 0.7 * min(profile window, 131072), or the user sent /compact, or the last error was overflow:
    summary = the same model, thinking off, capped near 2048 tokens
    replace messages outside the last ~12000 tokens with one summary
    keep tool-call groups whole
    never drop the latest user message
    reload todos, git status, and files written this run
    leave the full transcript in .teenva/sessions/<id>.jsonl
```

`/compact` keeps that tail. `/compact done` folds the tail and summarizes everything before the latest user message. A second overflow uses a smaller tail. A third, or a compact that cannot change the payload, stops and tells the user to re-read the history file. The API fitter does not summarize a Teenva Coder request and does not drop its tools.

The summary must keep:

- The user’s original request and any later corrections.
- Files changed and the point of each change.
- Commands that ran and whether they passed.
- Open errors.
- Decisions the user made (approvals, rejected plans).

The summary must drop:

- Full file bodies that can be re-read.
- Successful command output longer than a few lines.
- Abandoned approaches, except one line on why they were abandoned.

A later compact merges the previous summary into the new one instead of clipping it. Never drop the latest user message.

`ToolResultCache`: store the full tool output by id. The transcript gets the first ~8 KB and a line that says the rest is cached. A later read of that id returns the rest, capped again. That is how a test log larger than the window stays out of the transcript.

## Repo map

Build it once per session and refresh when the model’s search finds a new top-level area or when git status changes a lot.

Include:

- Root folders, one level deep, with a guess of role (`src`, `test`, `docs`).
- Package manifests and the scripts they declare (`npm test`, `cargo test`).
- The text of `AGENTS.md`, `README` first screen, and always-on rules.
- Languages by file count, not a file list.

Exclude `node_modules`, build output, and lockfile bodies. Put lockfile *names* in the map so the model knows they exist.

This map is not a semantic index. It is the cheap layer. The `search` tool consults `.teenva/search-index.json` when that file was written by the `teenva-hash-v1` embedder: hashed vectors over symbol-sized chunks, rebuilt for a saved file. A question with no shared term stays on lexical search. Literal queries stay on lexical search.

### When to delegate

The working-style block ends with a static "Delegating" block (under 700 characters): use a subagent (`task` explore or review) for broad exploration or a review of a large change, run independent subtasks in one turn, use `best_of_n` only for a hard task a test can compare, and do not delegate a small fix. It is plain text without dates or counts, so the prompt prefix stays stable. Switch: `teenva.agent.delegationNote` (editor, default on) or `TEENVA_DELEGATION_NOTE=0`. The standalone `SYSTEM_PROMPT` is unchanged.

### Trim for small tasks

The map, the rules and the skill list are resent on every model round, and the map is most of that (about 14,000 of 19,000 characters on this repository). `teenva-agent/src/prompt-trim.ts` classifies the user's message with a pure function, `classifyTask`. A narrow change (a bug fix, a rename, a named file) is `small`. An open-ended, long, multi-part or unclear request, a long conversation (8 or more earlier turns), plan or ask mode, or an empty message is `full`, and `full` sends everything as before.

For a `small` task the prompt gets a compact map (header, partial-scan warning, top of the tree, architecture, main languages, lockfile names, a few manifests; no README or AGENTS.md excerpt, capped at 4,500 characters), rules that do not match the message shortened to their source path plus every never, always, must and do-not line, and a skill list with one short line per skill (the rest by name only). The boundary note, working-style block, safety and mode text, goal and memories (capped) stay. Measured on this repository for "fix the typo in `<file>`": editor context 19,103 to 7,094 characters (about 4,780 to 1,770 tokens), repo map 14,042 to 2,033. The editor remembers the first small decision for a conversation (`TrimSessionMemo`), so a follow-up does not change the cached prefix; one `full` message makes the rest of that conversation `full`.

Switch: `teenva.agent.trimPrompt` (editor, default on) or `TEENVA_PROMPT_TRIM=0` (any process). The editor passes the turn to `teenvaCodingAgentContextText`; the standalone runtime trims when `buildSystemPrompt` gets `trim: { query }`.

## Rules and skills

File layout to support, in precedence order (later overrides earlier on the same topic):

```text
~/.teenva/rules.md                 # user, all projects
<workspace>/.teenva/rules/*.md     # project
<workspace>/AGENTS.md              # also read, shared with other agents
<workspace>/.teenva/skills/<name>/SKILL.md
```

Front matter:

```yaml
---
description: How this service handles database migrations
apply: always | auto | manual
globs: src/db/**/*.ts
---
```

- `always` — in the stable-as-possible rules block, so keep it short.
- `auto` — listed in the skill catalog; the model calls `load_skill`.
- `manual` — only when the user types `/name` or `@name`.
- `globs` — injected beside a tool result that touches a matching path.

When the agent makes a repeated mistake, the user can say “add a rule.” The agent writes a short `.teenva/rules` file. Add a rule only after a repeated mistake, and point at an example file instead of pasting a style guide. A linter beats a paragraph.

## Memories

A memory is a skill the agent may edit: `.teenva/memories.md`, capped (start at 200 lines). The model may append a fact that will still be true next week (a port, a weird build flag, a product decision). It may not append the current task’s todo list. The runtime shows the write in the transcript so the user can delete it. When the file is longer than the budget, `readMemoriesForTask(host, query)` keeps the lines most relevant to the task (BM25 over the lines, newer lines preferred, lines saying important/never/always/must/pinned always kept) with a footer counting the omitted ones; `TEENVA_MEMORY_RANK=0` restores the first 200 lines. Signed-in Coder syncs `.teenva/memories.md` with the server store by default. The server copy is the source of truth; the local file is a cache. Set `TEENVA_MEMORY_SYNC=0` to keep the local file only. Sync pulls the server copy first, merges local-only facts, and pushes with `GET/PUT/DELETE /api/v1/coder-memories` (etag/409, 64 KB / 200 line cap, secrets redacted). Offline, the local file stays in use.

Shipping it for interactive sessions is that file plus a tool. Do it after compaction works, or the memory file becomes a second transcript.

## Per-model overlays

| Model class | Overlay |
| --- | --- |
| Strong frontier (large window, reliable tools) | Normal prompt. `apply_patch` allowed. Parallel reads allowed. |
| Teenva default, 16k output | “Put code in tools, not in the assistant message. One edit per turn if the edit is large.” Output-limit nudge enabled. |
| Small or local | Fewer tools (no browser, no subagents). Search-replace edits only. Lower max turns. Stronger “read the file before you edit it.” |
| No tool calling | Do not pretend. Use a text protocol only for local models that need it, and test it. A silent fallback that parses markdown fences will corrupt files. |

## Editing rules inside the prompt

These lines earn their tokens:

- Read a file before editing it. If the read is stale because you just edited it, read it again.
- The edit tool’s search text must match the file exactly once. If it matches zero or many times, read the relevant range and retry. Do not widen the search to the whole file to force a match.
- Do not revert user changes you did not make. If a read disagrees with your last edit, stop and look.
- Shell is for programs: tests, builds, git status. Creating files with `cat >` is a mistake the plan guard should also block in plan mode, and the agent prompt should discourage in agent mode.
- After a code change, run the project’s test or typecheck if the repo map names one, then fix what it reports.

## Observability

Every run logs, locally, without file contents:

- model id, turn count, tool counts, compaction count
- stop reason
- token estimate versus provider-reported input tokens
- retries and their error class

When the estimate is wrong by more than 2×, fix the estimator. Use the provider’s previous input count as a floor. That log is also the seed of the eval dashboard.
