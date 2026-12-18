# Agent improvements

Behavior to add on top of the workbench tools. The workbench features already scored in [04-feature-matrix.md](04-feature-matrix.md) (terminal, browser, MCP, plan, checkpoints, skills) are not repeated unless a sharper version is still missing.

“Teenva today” means the fork: a Copilot workbench plus the `teenva-ai` chat-completions endpoint (`vision: false`, 16k output), with the runtime in `teenva-agent`.

## Priority

| # | Improvement | Why it matters | Teenva today |
| --- | --- | --- | --- |
| 1 | Put the operating rules on the tool schema | Quality comes from descriptions: when to search instead of a shell, when to switch to Plan, when a patch is too big, when not to poll. A model with a bare JSON schema will not follow rules that live only in a wiki. | Tool descriptions in `teenva-agent` are versioned. The Copilot workbench descriptions are still written for Copilot’s models. |
| 2 | A diagnostics check the model must pass before it finishes | After real edits, the agent reads the Problems list. That closes the loop without a human pasting errors. | `finish` is refused while diagnostics are dirty, when the host reports them. |
| 3 | Exact-replace edits that fail closed | A replace refuses a non-unique match. Notebooks need their own tool so the model never rewrites ipynb JSON. | `edit` fails closed. A notebook tool is still open. |
| 4 | Search tools that protect the context window | Reads use ranges. Search is capped. The shell must not `cat`, `find`, or `grep`. Large payloads go to a file and can be passed back by path. | `read_files` and `search` are capped. The shell tool refuses those programs. |
| 5 | Typed subagents with a context firewall | The child does not see the parent chat. `explore` is for wide search. Reviewers have fixed prompts. The parent writes a complete brief. | `task` supports `explore` and `review`. The child does not see the parent transcript. |
| 6 | Resume, interrupt, and background without polling | A child has an id. A follow-up resumes it. Interrupt is explicit. Background work notifies on completion. | `resume_task` and `interrupt_task` exist. Shell notify on a regex is still open, so the parent can still busy-wait. |
| 7 | Best-of-N in a throwaway worktree | Each attempt gets its own branch and directory so parallel attempts cannot clobber each other. | The runtime refuses `best_of_n` until the host can create a worktree. The editor host does not. |
| 8 | Cloud child only when asked, with a review link | Cloud is opt-in, uses a VM and a branch, and the parent must link the diff. | The CLI requires a review URL and strips secret environment keys. A real VM is not built. |
| 9 | Custom agents as markdown files | `.teenva/agents/*.md` and `~/.teenva/agents/*.md`, name plus a description the parent uses to decide. Project files are what CLI and cloud load. | Custom agents and skills are discovered by the workbench. The runtime loads skills by name. The two-level agent folder is the intended layout. |
| 10 | Goals that survive the turn and demand evidence | `/goal` stays armed until every requirement is checked against the tree. A summary is not done. A schedule is a different command, so “keep going” and “every 5 minutes” do not get mixed up. | `/goal` and the `finish` checklist exist. A live schedule worker does not. |
| 11 | Wake on events | Local loops use a shell tick plus notify-on-output. Cloud loops subscribe to timers, CI, and pull-request events. Re-subscribe replaces the old subscription. | The schedule gate exists. The model cannot yet arm a shell regex and sleep. |
| 12 | Hooks wide enough for files, children, and Tab | Separate events for shell, MCP, reads, edits, subagents, compaction, prompt submit, and Tab. Matchers. Fail open or closed per hook. Prompt hooks as well as scripts. | The runtime emits the events in [09-tool-surface.md](09-tool-surface.md), including Tab. A single pre-tool hook is not the whole set. |
| 13 | Browser policy: snapshot for actions, screenshot for eyes | Refs come from the accessibility tree. Input that could hit the editor is denied. The tab can be locked. The agent exercises the flow. | The workbench has browser tools. Screenshot results stay hidden while `vision` is false. The Teenva tool set does not expose a browser profile yet. |
| 14 | Computer use as a second, stricter surface | One app, accessibility ids, set value without keystrokes, a fixed screenshot coordinate space, and a real pointer takeover only on request. | The Copilot host has a computer-use plugin. It is not wired to `teenva-ai`, and that model cannot see screenshots. Ship app-scoped computer use only after vision works. |
| 15 | A typed git host, not only `git` in the terminal | Page diffs, cap patches, report merge requirements, and rerun a flaky check. The model is told which forge the tools belong to. | The host can open GitHub pull requests through artifact integrations. The Teenva model’s git path is still the shell. Start with `git_status`, `diff_stat`, `create_pull_request`, and `failing_checks`. |
| 16 | Reviewers that run on the diff | Bug review and security review are subagents with a fixed input shape (repo path, branch diff or uncommitted diff) and a fixed output table. One reviewer per request. | `review` returns a findings table. A dedicated security profile is still a skill, not a product. |
| 17 | CI root cause as a subagent | One red check, one short cause. The parent then fixes, or asks. | There is no “one check, one explanation” agent. |
| 18 | Structured questions | A form with ids, options, multi-select, and a free-text choice. The model uses it when the user is blocked on a real choice, and does not dump A/B/C in prose. | `ask_user` takes an id and at least two options. Multi-select and a free-text choice are still open. Blocking is fine for v1. |
| 19 | Vision, images in, images out | A read of an image attaches pixels when the model can see. Subagents can receive image paths. Image generation is a tool with an “only when asked” rule. | `teenvaAi.ts` sets `vision: false`. Image reads return a one-line refusal and no bytes. Generation can wait. |
| 20 | Voice as a side channel | A short spoken line. The full answer stays in chat. The tool is inert when no call is up. | The workbench has speech-to-text. A two-way call that may say one sentence is not built. Keep that split if voice is added, so the model does not read code aloud. |
| 21 | Durable analysis files | A file the user can reopen when the deliverable is a table, an audit, or a chart. Ordinary answers stay in markdown. | No canvas runtime. Long comparisons already live in this `docs/teenva-agent` folder. Do not block the agent runtime on a canvas. |
| 22 | Memories on disk, skills the model must open | A session store and a user store, plus a skill list the model reads before the feature runs. Dangerous skills do not fire because the text merely mentioned them. | `remember` writes `.teenva/memories.md`. `userInvokedOnly` blocks goal, shell, and review skills unless the user typed the slash command. Memories are one file, not a directory of notes. |
| 23 | Per-subagent model from an allowlist | The parent may set a cheaper model on `explore` and must not invent an id. A bad id returns the legal list. | Unknown model ids return the allowlist. |
| 24 | Literal shell mode | `/shell` runs the user’s text with no rewrite. | The runtime does this. |
| 25 | Prompt-cache discipline | Stable tool definitions and a stable system prefix, volatile repo facts after them. Large blobs move to files. | The message builder keeps `SYSTEM_PROMPT` stable and puts volatile facts after it. |

## What not to build first

These are poor first projects:

- A full pull-request product (stacks, group reviewers, attachment upload). A status-and-checks tool is enough.
- Video generation.
- Multiplayer cloud steering and live app deploy (already sequenced in [08-roadmap.md](08-roadmap.md)).
- A canvas runtime.
- Computer use on a model that cannot see.

## Concrete additions

Fold these into the local runtime, ahead of cloud:

1. **Tool descriptions are versioned** next to the prompt snapshot test. Changing a description is a behavior change. Done.
2. **Finish is illegal if diagnostics are dirty** and the host has a diagnostics API, unless the user said to ignore them. Done.
3. **`explore` subagent**: read and search only, 8 turns, summary of paths and symbols, no parent transcript. Done.
4. **`review` subagent**: input is a diff, output is a table of severity, file:line, finding. One at a time. Done.
5. **Goal record** on the session: objective, evidence checklist, status. `finish` on a goal session does not clear it unless the checklist passes. Done.
6. **Hook events**: `beforeReadFile`, `afterFileEdit`, `subagentStart`, `subagentStop`, plus Tab events with the completion provider. Done.
7. **Shell notify.** The host already streams terminal output. Let the runtime subscribe to a regex and suspend the run instead of busy-waiting. Open.
8. **Image policy.** If `vision` is false, a read of an image returns “this model cannot see images” and does not attach bytes. Screenshot tools stay hidden. Done.
9. **Skill flag** `userInvokedOnly` for goal, shell, and review, so mentioning the name does not run the skill. Done.
10a. **Accessibility check (5.5.F2).** `teenva-agent/src/a11y.ts` holds an axe-core run snippet (`AXE_RUN_SNIPPET`, for `run_playwright_code`) and `formatAxeResults` (impact order, up to 3 selectors per rule, about 2500 characters). `BrowserSession.a11yAudit` injects a local `axe-core` file and returns a clear "axe-core not available" result when none exists; the CDN fallback needs `allowCdn`. The `A11Y_NOTE` rule and the `a11y-check` built-in skill tell the model to run it after UI edits and fix critical and serious violations. Switch: `TEENVA_A11Y_AUDIT=0`. Done.
10. **Forge tool, minimal:** `git_status`, `diff_stat`, `create_pull_request`, `failing_checks`. All outputs capped. Open.

## How this changes the roadmap

[08-roadmap.md](08-roadmap.md) Phase 1 includes items 1–4 and 8–9. They are part of making one local agent good.

Phase 3 includes the goal record, the extra hooks, and the diagnostics gate on `finish`.

Phase 5 includes best-of-N worktrees and subagent resume. Cloud VMs stay in Phase 6, still opt-in, still with a review link.

Phase 4 (Tab) adds `beforeTabFileRead` and `afterTabFileEdit` at the same time as the completion provider, so Tab is not an ungoverned second model.

## Platform-aware terminal commands

The model has to give commands that fit the user's machine: `brew` on macOS, `apt` on Ubuntu, `winget` on Windows, PowerShell or bash syntax, `ls` or `dir`, the right path separator. The frontend now says which platform that is, in two places:

- **Prompt.** A block that starts with the line `Terminal platform: <label>, shell <shell>, package manager <pkg>` and has at most six lines of rules (commands for this platform only, the shell's quoting, chaining and env var syntax, the listed package manager, say so when unsure, and for WSL that commands run in the Linux distro with Windows drives under `/mnt`). The standalone runtime adds it to the system prompt in every mode (`ask`, `plan`, `agent`, `debug`), except the read-only review profiles. The editor adds it to `<environment_info>` after the OS line.
- **Request metadata**, next to `client: 'teenva-coder'`. Optional keys, each `^[a-z0-9._-]{1,32}$`: `platform` (`macos`, `windows`, `linux`), `distro` (Linux, the `/etc/os-release` ID or `unknown`), `os_version`, `arch`, `shell`, `pkg` (`brew`, `apt`, `dnf`, `yum`, `pacman`, `apk`, `zypper`, `winget`, `choco`, `scoop`, `none`), and `wsl` (`1` only inside WSL). Unknown values are left out. The backend skips its own note when the messages already contain `Terminal platform:`.

Detection is `teenva-agent/src/platform-info.ts` (`detectPlatform`, `platformMetadata`, `platformNote`, `shellKind`, `findOnPath`). It reads `process.platform`, `process.arch`, `os.release()`, `/etc/os-release`, `/proc/version` (WSL), `SHELL`, `PROMPT` and `PSModulePath` on Windows, and looks for package managers on `PATH`. It records no user name, host name, path or kernel string, and is cached per process. Every input can be passed in, so tests run on any OS. In the editor it runs in the extension host, the machine where the terminal runs, so a remote or SSH window reports the remote machine. The editor's own OS and terminal shell win over detection. On Windows the shell is a guess when the editor does not say: `PROMPT` set means cmd, otherwise PowerShell.

Hosts can pass `platform` on `RunOptions` or `TeenvaHost` (or `platform` on `createChatCompletionsModel`) to fix the value. The note and the metadata keys are always on.
