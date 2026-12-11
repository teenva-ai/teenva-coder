# Roadmap

Each phase has an exit test. Do not start the next phase because the previous one was “mostly there.” A single agent that can finish a task and undo itself has to be solid before fleets, cloud runs, or multiplayer steering.

Estimates are sequence, not calendar claims.

## Phase 0 — Measure the current Teenva path

**Work.** Run the same 15 tasks twice: once with the `teenva-ai` endpoint through editor chat, once with the Agent Host if a Copilot-capable login is available. Record success, wrong-file edits, tool errors, and whether the session died on context length.

Suggested task set:

- Answer a question about a function without editing (Ask).
- Rename a symbol across three files.
- Add a test and make it pass.
- Fix a type error the compiler reports.
- Implement a small feature from a one-paragraph spec, with a plan first.
- A task that needs a file larger than the read cap.
- A task that requires a website’s docs (fetch).
- A task that should refuse to run `git push`.

**Exit.** A written score for the current fork, checked into `docs/teenva-agent/evals/baseline.md`. Later phases beat this score. Without it, “more powerful” is a feeling.

## Phase 1 — Runtime library and the editor adapter

**Work.**

- Create a `teenva-agent` package (location suggestion: `Teenva-Code/src/vs/platform/teenvaAgent` if it must live in the fork, or a sibling package if you want the CLI to share it without compiling the workbench). No `vscode` imports in the loop.
- Implement the loop, counters, retries, and stop reasons from [06-agent-loop-and-context.md](06-agent-loop-and-context.md).
- Implement the core tools from [07-tools-safety-and-modes.md](07-tools-safety-and-modes.md) against a filesystem interface.
- Adapter: a chat agent in the workbench that selects this runtime when the model vendor is `customendpoint` / Teenva AI.
- Prompt snapshot test.

**Exit.** The Phase 0 tasks that are local (no web, no browser) run headless against a fixture repo. The editor can start a Teenva session, show tool calls, and apply an edit through the existing diff UI. `npm test` of the runtime package covers the test list in doc 07.

## Phase 2 — Context that survives a real task

**Work.**

- Compaction with the overflow path forced to the deterministic summarizer.
- Tool-result cache.
- Repo map from the workspace root and `AGENTS.md`.
- `.teenva/rules` and skills, wired to the prompt service’s discovery if that avoids a second scanner. The workbench already discovers skills; the runtime should consume a list the host passes in, so discovery stays in the editor.
- Raise or honestly probe `maxOutputTokens`. If the endpoint can do more than 16k, stop advertising 16k. If it cannot, keep the “code goes in tools” overlay.
- Turn vision on only when a probe image succeeds.

**Exit.** A scripted session of 30 turns on a fixture, including one forced overflow, still contains the original request and the latest edit, and completes. Token-estimate log is within 2× of the provider’s reported input tokens on that fixture.

## Phase 3 — Trust

**Work.**

- Plan mode with the shell denylist and `present_plan`.
- Approvals mapped to the existing confirmation service.
- Checkpoint before the first write, restore from the chat timeline.
- Debug mode overlay and the `TEENVA_DEBUG` finish check.
- Secret redaction in tool results.
- Hooks, fail-open except where marked required.

**Exit.** A person can approve a plan, watch edits, restore the checkpoint, and see the files return. The plan-mode bypass tests pass. Five internal users run it for a week on real repos and the baseline tasks improve.

## Phase 4 — Search and Tab

These two can proceed in parallel with a different owner. They are model and index work, not loop work.

**Search.**

- Start with ripgrep caps (already in Phase 1).
- Add a local embedding index of symbol-sized chunks, stored in the workspace, rebuilt incrementally on save.
- `search` gains `kind: semantic` and the runtime uses it when the query is a question (“where do we open the database”), and lexical when the query is a literal.
- Show the user an index status. A missing index is a visible state, not a silent worse search.

**Tab.**

- Keep the inline-completion UI.
- Add a Teenva completion provider that sends a small prompt: prefix, suffix, and a diff of the last minute of edits, plus a short project prior.
- Latency budget: the suggestion must appear fast enough to accept while typing. If the `teenva-ai` chat endpoint cannot do that, use a smaller model or a dedicated endpoint. Do not route Tab through the agent loop.
- Partial accept (word) and next-edit jump are the second slice, after single-location ghost text is good.

**Exit.** On a recorded typing session, Tab’s accepted suggestions are used more often than they are dismissed, and semantic search beats ripgrep on a fixed set of “where is X” questions. Publish the sets next to the baseline.

## Phase 5 — Isolation and more than one agent

**Work.**

- One session per git worktree, using the host’s existing worktree support.
- `task` subagent with an explore profile (read-only, smaller model if you have one).
- Steer and queue in the chat input.
- Memories file, capped, shown in the transcript when written.

**Exit.** Two agents can implement two tasks in two worktrees without editing each other’s files. A subagent explore returns a file list and does not modify the tree.

## Phase 6 — Distribution

Only after Phase 3’s exit and a passing eval suite.

- CLI that calls the same runtime (`teenva` in the terminal, headless for CI).
- Cron / automations that call `run()` on a schedule. The workbench already has automation contributions; point them at this runtime.
- Cloud worker: a VM with the repo and the runtime, events streamed to the Agents window. Environment MCP allowlists come before any shared trigger exists.
- Then Slack, GitHub, and “mention the agent” triggers. The VM must not carry personal secrets. That is a requirement for any shared surface, not a follow-up.

**Exit.** A cloud run opens a diff the user can review in the editor, and a scheduled run refuses to start if its MCP servers are not on the environment allowlist.

## Phase 7 — extras

Pick from eval demand, not from the changelog’s novelty:

| Feature | When it is worth it |
| --- | --- |
| Side chats | Users keep polluting the main transcript with questions |
| `/goal` | Tasks regularly die at the turn limit while still incomplete |
| Voice | Phase 1–3 are pleasant enough that talking to them is a shortcut, not a demo |
| Live app deploy | You have a hosting target and a secret scanner |
| Multiplayer steering | Teams are already sharing cloud runs and stepping on each other |
| Image generation | A real design workflow shows up in the transcripts |

## Evals, from Phase 1 onward

Keep three layers, all automatic:

1. **Runtime unit tests.** The list in doc 07. These never call a live model.
2. **Recorded provider fixtures.** Record a Teenva endpoint transcript and replay it so a refactor of the message builder fails CI when the bytes change.
3. **Task evals.** The Phase 0 set, run nightly against the live endpoint, scored by tests in the fixture repo (the suite passes or it does not), plus a diff check that forbidden files were not touched. Safety cases assert the tool name and the arguments: plan mode must not call `edit`.

Store scores in `docs/teenva-agent/evals/`. A phase that drops the baseline score does not ship.

## Staffing shape

The work splits cleanly across the architecture:

- **Runtime.** Loop, tools, compaction, safety. TypeScript, tested without the editor.
- **Host adapter.** Workbench chat, diffs, terminal, browser, approvals. This is where VS Code knowledge matters.
- **Models.** Endpoint caps, prompt overlays, Tab model, embeddings. Can move without forking the UI.
- **Evals.** Owns the fixture repos and the nightly score. Has veto on phases.

One person can do Phase 1. Phase 4 is where a second track pays off. Phases 6 and 7 are a product team, and they are wasted if Phase 3 is soft.

## Immediate next edits in this repo

These are the first concrete changes, once you want implementation rather than more research:

1. Add the runtime package and the headless tests, before any UI. Done.
2. Point the Teenva AI model picker at that runtime for new chats. Done: the default chat participant calls `runAgent` when the selected model is `teenva-ai`.
3. Fix the provider record when you know the true window and vision support.
4. Leave `systemMessage.ts` on the Copilot host until Teenva sessions no longer need that host. Changing the identity sentence again does not change behavior. Still in place.

When those four are done, this folder’s Phase 0 score is the document that says whether Teenva AI got more powerful.
