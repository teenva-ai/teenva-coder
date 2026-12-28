# Teenva Coder: AI-Powered Coding Tool Build Plan

## Status

Updated 12 December 2026.

Teenva Coder is a fork of VS Code (Code OSS) with its own product identity, themes, welcome and onboarding, a bring-your-own-model chat, and a Teenva agent runtime. The editor is the host. The loop lives in `teenva-agent` and is wired in through `extensions/teenva-agent/src/extension/teenvaAgent/`.

The early plan described new folders (`lsp-teenva`, `mcp-teenva`, `ai-teenva`, `chat-teenva`). Those folders were not created. The same jobs are done by the existing workbench language client, the workbench MCP and chat contributions, and `teenva-agent`.

## What is not done

These items from this plan are still open.

### Repository, release, and distribution

- A Teenva-owned git remote, a tagged fork point, and a written record of the baseline commit are not set up.
- There is no Teenva CI/CD pipeline, no version-bump automation, and no installer set (DMG, MSI, DEB, RPM, tarball).
- Auto-update and rollback for Teenva builds are not set up. The fork still uses the upstream update machinery.
- There is no download page, GitHub release, Homebrew tap, or Mac App Store package for this product.
- Baseline performance numbers are not recorded: cold start, memory, AI latency, language-server startup, or file-watch scale.

### Quality

- The plan’s `test/unit/ai-teenva/` suite does not exist. `teenva-agent` has its own tests (53 passing). A full workbench `pnpm run test-node` pass is not the current status record.
- There is no end-to-end chat test, no inline-completion test across file types, and no Playwright integration runner for this product.
- Windows, Linux, and a second Mac architecture have not been verified for this fork. Dock icon and keyboard behavior were checked on the development Mac only.
- No SAST pass (SonarQube, Coverity) and no recorded `pnpm audit` for this fork.
- Startup, memory, AI latency, and large-repo benchmarks in `scripts/benchmarks/` were not added.
- The success metrics (start time, latency, memory, satisfaction, downloads) have no measurements.

### Product behavior still open

- The default model still has `vision: false`. Image reads return a refusal and do not attach bytes. Screenshot tools stay hidden from that model.
- The editor host does not create a git worktree, so `best_of_n` refuses inside the app.
- A Tab typing score is not recorded. The completion provider exists. Whether accepted suggestions beat dismissals is unknown.
- Live task scores against the real endpoint are not written. `docs/teenva-agent/evals/baseline.md` is not a measured run.
- Slack and GitHub mention triggers are not built.
- A cloud VM that streams events into the Agents window is not built. `teenva cloud` only requires a review URL and strips secret environment keys.
- Shell notify (suspend the run until terminal output matches a pattern) is not built.
- Side chats, voice, live app deploy, multiplayer steering, and image generation are not built.
- Computer use, video generation, a canvas runtime, and a full git-host client are out of scope.
- A dependency graph for imports and exports is not a Teenva module. Symbol and file context comes from the editor and the workspace map.
- There is no Teenva debug assistant that suggests breakpoints or explains stack frames. Debug mode in the runtime is a prompt-and-tool profile.
- The planned `teenvacoder.ai.dataCollection`, `privateMode`, and `contextSharing` settings do not exist. Telemetry remains the upstream opt-in control.
- A separate brand-guidelines document, a web favicon pack, and recolored file-browser icons were not produced. Generic codicons stay.
- User docs named in this plan (`GETTING_STARTED.md`, `FEATURES.md`, `USER_GUIDE.md`, `AI_PROMPTS.md`, `TROUBLESHOOTING.md`, `RELEASE_NOTES.md`) and architecture decision records were not written. Agent notes live in `docs/teenva-agent/`.

## What is done

### Foundation

- The VS Code OSS tree is this workspace. `pnpm run compile-client` builds the client. Development launch is `./scripts/code.sh`.
- Node.js 24 and pnpm 12.26.0+ are the required toolchain. Upstream lint and TypeScript checks remain (`oxlint`, Stylelint, `pnpm run typecheck-client`).
- `product.json` identifies the app as Teenva Coder: `nameShort` and `nameLong` are both Teenva Coder, `applicationName` `teenvacoder`, `dataFolderName` `.teenvacoder`, `urlProtocol` `teenvacoder`, Windows AppUserModelId `Teenva.Coder`, macOS bundle id `com.teenva.coder`. Packaged builds are written to `Teenva-Coder-<platform>-<arch>`.
- `README.md` describes Teenva Coder. The license stays MIT, and `licenseUrl` points at the Teenva license file.

### Brand and first-run UI

- Default themes are labeled Teenva Dark and Teenva Light. Theme ids stay `Dark 2026` and `Light 2026`. The chrome uses the ink and paper palettes. The Mac editor default is SF Mono at 13px. High-contrast themes are unchanged.
- The dock icon, title bar, banner, walkthrough, update tooltip, and welcome tab use the Teenva logo.
- The welcome screen uses the Teenva logo and the short name, with the subtitle “An AI coding tool that runs on your models.”
- First-run onboarding offers “Set up Teenva AI” (`teenva.ai.setup`) and “Start coding.” The default view does not show GitHub, Google, Apple, or Microsoft sign-in.

### Language features, MCP, and models

- Hover, go to definition, rename, code actions, diagnostics, document highlight, signature help, and completion come from the workbench language client and the built-in language extensions. A second LSP client was not added.
- MCP server discovery, configuration, and tool calls are the workbench MCP contribution. A scheduled run refuses to start when a requested MCP server is missing from the environment allowlist.
- The built-in model is vendor `customendpoint`, group `Teenva AI`, id `teenva-ai`, endpoint `https://ai-api.teenvaai.in/api/v1/chat/completions`. Setup is `teenva.ai.setup`. Keys go through the language-model secret store. An unconfigured model opens a setup form before send, for Teenva AI and for other vendors.
- Chat, streaming markdown, code blocks, history, and the input box are the workbench chat panel. The getting-started tip is hidden, and the signed-out “Add Models / Sign In” card is not shown.
- Ask, Plan, Agent, and Debug are runtime modes. Plan cannot run a shell. The model cannot switch itself out of plan in the same turn. Debug requires a hypothesis and removal of `TEENVA_DEBUG` markers before `finish`.
- Slash skills load on demand. Skills marked user-invoked run only when the user types the slash name.

### Agent runtime

`teenva-agent` is the loop. It does not import `vscode`. The editor adapter supplies the workspace, diagnostics, hooks, the search index, steering, and checkpoints.

- Tools: `read_files`, `search`, `edit` (fails unless the old text matches once), `delete_file`, `run_terminal`, `ask_user`, `todo_write`, `load_skill`, `finish`, `present_plan`, `task`, `resume_task`, `interrupt_task`, `best_of_n`, `remember`.
- GitHub tools: `git_status`, `diff_stat`, `create_pull_request`, `failing_checks`. Outputs are capped. Creating a pull request needs approval and does not push.
- `finish` is refused while diagnostics are dirty or a goal check fails.
- `explore` reads and searches for at most 8 turns and does not see the parent transcript. `review` returns a findings table.
- Context: workspace map, `.teenva/rules`, `AGENTS.md`, tool-result cache, and compaction. The system prompt stays stable. Volatile facts come after it.
- Search is lexical by default. `kind: semantic` uses `teenva-hash-v1` when the index has vectors. The editor writes `.teenva/search-index.json` and keeps at most 40 source files. On the fixed where-is fixture, hashed search is 8/8 and literal search of the question is 0/8.
- Tab is a short completion on the ghost-text UI. It sends the prefix, the suffix, and the last minute of edits, and it fires `beforeTabFileRead` and `afterTabFileEdit`. It does not enter the agent loop.
- Checkpoints are taken before the first edit. Restore puts files back and leaves the transcript.
- `/goal` stays armed until every check matches the tree. `remember` appends one fact to `.teenva/memories.md` (200 line cap). Steering delivers a note at the next tool boundary.
- Hooks cover session start and stop, tool call and result, file read and edit, subagent start and stop, prompt submit, compaction, and Tab.
- The headless CLI is `teenva` (`npm run teenva -- run --message "..."` from `teenva-agent`). `teenva schedule` enforces the MCP allowlist. `teenva cloud` requires a review URL and drops secret environment keys.
- The Agents window is `src/vs/sessions`. It is the session UI, with approvals and progress, not a separate `src/vs/sessions/teenvaStudio/` package.

## Phase checklist

### Phase 1 — Foundation

- [x] Fork of VS Code OSS present in this workspace
- [x] Node.js 24 and pnpm available for the build
- [x] `pnpm run compile-client` succeeds
- [x] Development launch through `./scripts/code.sh`
- [ ] New Teenva git repository, fork tag, and baseline commit notes
- [ ] CI/CD pipeline
- [ ] Recorded baseline performance metrics
- [ ] A current full `pnpm run test-node` result kept with this plan

### Phase 2 — Brand

- [x] Product name, data folder, URL protocol, and bundle identifiers
- [x] Teenva Dark and Teenva Light themes
- [x] Application icon and in-product logo on the main chrome
- [x] Welcome screen and first-run onboarding
- [x] `README.md` and `product.json` license fields
- [ ] Brand guidelines document
- [ ] File-browser icons recolored, and a web favicon pack
- [ ] Replacement of every remaining user-facing “VS Code” string
- [ ] `cgmanifest.json` ownership review

### Phase 3 — Language, MCP, and generation

- [x] Language features through the existing language client
- [x] MCP through the workbench, plus the schedule allowlist
- [x] Teenva model endpoint, setup command, and secret storage
- [x] Prompt and context assembly in `teenva-agent`
- [x] Streaming chat responses in the workbench chat panel
- [ ] A Teenva-owned dependency graph
- [ ] Vision enabled on the default model, after a successful probe and a measured context window
- [ ] The `lsp-teenva` and `mcp-teenva` module layouts in the original plan (superseded; do not add them beside the workbench)

### Phase 4 — Chat

- [x] Chat panel, markdown, code blocks, input, streaming, and session history
- [x] Ask, Plan, Agent, and Debug
- [x] Diagnostics gate before `finish`
- [x] Inline completion provider (Tab), separate from the agent loop
- [ ] Measured Tab acceptance on a recorded typing session
- [ ] A dedicated suggestion engine for TODO comments and pattern-based refactors
- [ ] The `chat-teenva` module layout in the original plan (superseded by the workbench chat)

### Phase 5 — Deeper integration

- [x] Ghost text for Tab
- [x] Git status, diff stat, pull request, and failing checks as tools
- [x] Checkpoint restore that keeps the transcript
- [x] Prompt-cache split (stable prefix, volatile facts after)
- [x] Agents window (`src/vs/sessions`)
- [x] Subagents, resume, interrupt, and one writer per workspace root
- [ ] Editor-created git worktrees, so `best_of_n` runs in the app
- [ ] Debug assistant for stack traces, breakpoints, and variable explanation
- [ ] Blame explanations and merge-conflict suggestions as their own tools
- [ ] A separate context and symbol cache module

### Phase 6 — Testing

- [x] `teenva-agent` unit tests, including tools, context, checkpoints, search, and the CLI
- [x] Where-is search fixture recorded in `docs/teenva-agent/evals/search-where-is.md`
- [ ] Live task scores in `docs/teenva-agent/evals/baseline.md`
- [ ] Workbench integration tests for chat, Tab, and git tools
- [ ] macOS (both architectures), Windows, and Linux verification
- [ ] Benchmark suite

### Phase 7 — Security and privacy

- [x] API keys in the language-model secret store, not in settings files
- [x] No sample API key stored in the tree
- [x] Cloud worker environment drops secret keys
- [x] Pull request creation requires approval
- [x] Plan mode does not run a shell
- [ ] `teenvacoder.ai` privacy settings from the original plan
- [ ] SAST and dependency-audit record
- [ ] IPC and filesystem review written down for this fork

### Phase 8 — Docs and release

- [x] This plan, plus `docs/teenva-agent/`
- [x] `README.md` and `CONTRIBUTING.md` present
- [ ] User guide, prompt guide, troubleshooting, and release notes
- [ ] Architecture decision records
- [ ] Installers, auto-update, and a public download channel
- [ ] Slack, GitHub triggers, and a cloud VM that streams into the Agents window

## Where the code lives

| Job | Location |
| --- | --- |
| Product identity | `product.json` |
| Themes | `extensions/theme-defaults/themes/2026-dark.json`, `2026-light.json` |
| Built-in model | `src/vs/workbench/contrib/chat/common/teenvaAi.ts` |
| Model setup | `src/vs/workbench/contrib/chat/browser/teenvaAi/teenvaAiSetup.ts` |
| Missing-config prompt | `src/vs/workbench/contrib/chat/browser/teenvaAi/modelConfigurationPrompt.ts` |
| Welcome | `src/vs/workbench/contrib/welcomeGettingStarted/` |
| Onboarding | `src/vs/workbench/contrib/welcomeOnboarding/` |
| Agents window | `src/vs/sessions/` |
| Agent loop | `teenva-agent/src/` |
| Editor adapter | `extensions/teenva-agent/src/extension/teenvaAgent/` |
| Agent notes | `docs/teenva-agent/` |

## Build commands

```bash
pnpm install
pnpm run compile-client
./scripts/code.sh
pnpm run test-node
pnpm run typecheck-client
```

From `teenva-agent`:

```bash
npm test
npm run teenva -- run --message "..."
```

## Still the working backlog

The live list is `docs/teenva-agent/TASKS.md`. The open work, in order, is:

1. Record a Tab typing session and live task scores. Do not invent either number.
2. Teach the editor host to create a git worktree, then run two agents in two worktrees.
3. Turn on vision only after **Teenva AI: Probe Model** succeeds and the context window is measured. Leave `teenvaAi.ts` unchanged until then.
4. Add shell notify.
5. Add Slack and GitHub triggers, then a cloud VM that streams a reviewable diff. Both need an external account or a worker host.
6. Release packaging, CI, and the user docs listed under Phase 8.

Side chats, voice, live deploy, multiplayer steering, and image generation wait until that distribution work has a real worker. Computer use stays off while the default model cannot see.

---

*Document version: 2.0*
*Last updated: 12 December 2026*
