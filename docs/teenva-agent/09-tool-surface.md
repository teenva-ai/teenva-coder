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
| `task` profile `edit` | An implement child in its own detached git worktree checkout (the `best_of_n` helpers in `worktree.ts`). It reads, searches, edits and runs commands only inside that checkout, and the checkout is removed when it finishes, fails or is interrupted. The result is a summary, a capped patch (24,000 characters), the changed files and an optional `check` command result. This workspace is not touched. Foreground only, agent and debug mode only, at most 2 at once (`TEENVA_EDIT_SUBAGENTS_MAX`, 1 to 4) and at most 8 checkouts beside the repository (`TEENVA_EDIT_WORKTREES_MAX`). Without git, or on a host that cannot create a worktree, it returns a refusal. The checkout starts from `HEAD`: uncommitted and untracked files (including `node_modules`) are not in it. `TEENVA_EDIT_SUBAGENTS=0` turns it off. |
| `apply_task_patch` | Write an edit child's files into this workspace. Every file must still equal the checkout's base (or already equal the result), otherwise nothing is written and the conflicts are listed. Deleting files needs approval. Binary, non-UTF-8, oversized and more than 40 files are listed and not carried back. |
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

### Tests and commits

`run_tests` (agent and debug mode only, off with `TEENVA_RUN_TESTS=0`) maps the files changed in this run and in the working tree, or the `files` you name, to related tests by naming convention and by the import graph (the host's code index when it has one, a scan of the workspace imports otherwise). It detects the runner (vitest, jest, mocha, `node --test`, pytest, unittest, `go test`, `cargo test`) and package manager from the manifests, builds an argv with no model-chosen flags (`pattern` is only the value of the runner's name-filter flag), runs it through `runArgv` with a timeout, and returns pass and fail counts with the first failing assertions. A run that finds no tests reports failure. The verification tracker counts it as a test tool.

`commit_message` is read-only and also works in ask and plan mode: it proposes a Conventional Commits message from the staged or working-tree diff (or `diff` text) and validates a given `message` with specific errors. It never commits. `git_commit` stages the named files and commits them with a valid message after approval, using argv only, without `--no-verify`, and never pushes. It is off unless `TEENVA_GIT_COMMIT=1` (`TEENVA_COMMIT_MESSAGE=0` turns the helper off).

`find_components` is read-only and works in every mode (off with `TEENVA_FIND_COMPONENTS=0`). It lists the workspace's UI components (React and Solid functions returning JSX, `forwardRef`/`memo`, Svelte, Vue, Angular `@Component`) as `Name  path:line  props  importers`, most imported first, with `[shared]` on components under `components/ui|common|shared|primitives|atoms` or imported by 3 or more files. Input: `query` (name, path or prop), `dir`, `limit`. Importer counts come from the files' own imports (relative and `@/`-style aliases). The same extractor adds `kind: component` symbols to the code index (`signature` = `props=a,b; framework=react`; off with `TEENVA_COMPONENT_INDEX=0`), which the editor's reuse guard reads.

`ui_lint` is read-only and works in every mode (off with `TEENVA_UI_LINT=0`). Input: `path` (workspace file) or `text`, optional `kind` (`css`, `tailwind`, `jsx`, inferred from the extension). It extracts the workspace's design tokens (CSS custom properties in `:root`, `.dark`, `[data-theme]` and `@theme`, SCSS and Less variables, `tailwind.config` `theme`/`theme.extend`, W3C and Style Dictionary JSON tokens, literal TS/JS theme objects; cached for a minute) and reports raw hex/rgb/hsl colors, px/rem spacing and font sizes, arbitrary Tailwind values (`p-[13px]`, `bg-[#123456]`) and inline style literals as `file:line:col rule found -> suggestion`, naming the token (`use var(--space-4)`) when an equal or, for colors, near one exists. Values off the token scale (or off a 4px grid / default type scale when the workspace has no tokens) are `off-scale`. At most 50 findings. `stylelint`, `npm run lint:css|lint:styles` and `prettier --check` count as check commands for the verification nudge; a `ui_lint` call does not (it does not build or test). The same extractor adds `kind: token` symbols to the code index (`signature` = `type=color; value=#3b82f6`) and the editor repository map ends with a short `Design system:` block (frameworks, token files, key tokens, components dirs, at most 900 characters; only when a design system is detected). Both are off with `TEENVA_DESIGN_SYSTEM=0`. `UI_TOKEN_NOTE` (in `ui-guidance.ts`) is the static working-style line for UI edits.

## What this surface is for

1. **Context is a budget.** Capped reads and search, cached large results, and explore subagents keep the parent transcript small.
2. **The schema is the policy.** Plan rules, approval, and “do not cat the file” are written on the tool.
3. **Specialists are files.** Review and custom agents are prompts with an id.
4. **Waiting is event-driven.** Background work should wake the model. The model should not sit in a sleep loop. Shell notify on a regex is still open.
5. **Risky work is isolated.** Best-of-N gets a worktree. Cloud gets a VM, a branch, and a review link, and only when asked.
6. **`/shell` is literal.** When the user names the command, the runtime runs that text and does not rewrite it.
