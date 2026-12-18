# Tools, safety, and modes

## Core tool contracts

Schemas should be strict and small. Accept a few documented aliases (`path`, `files`, and a bare string for reads) and reject anything else with the validation error fed back to the model. A validation error is a tool result, not a thrown run.

### `read_files`

```json
{
  "files": [
    { "path": "/abs/or/workspace-relative", "start_line": 1, "end_line": 200 }
  ]
}
```

- At most 10 files per call.
- At most 400 lines or ~32 KB per file in the result. Include the total line count when truncated so the model can page.
- Images (png, jpg, gif, webp) return as image blocks only if `model.vision` is true. Otherwise return a one-line refusal telling the model to use a vision model or a text description.
- Refuse binaries that are not images.
- Timeout 10 seconds per file.

### `search`

```json
{ "query": "createSession", "glob": "*.ts", "path": "src" }
```

- Ripgrep first.
- Cap output at 100 matches or 32 KB.
- If a semantic index exists later, add `"kind": "lexical" | "semantic"` and default to lexical until the index is trustworthy. A bad semantic hit is worse than grep, because the model believes it.

### `edit`

One logical tool, two grammars selected by the model profile.

Search-replace, for models that copy source faithfully:

```json
{
  "path": "src/app.ts",
  "replacements": [
    { "old": "exact text", "new": "replacement" }
  ]
}
```

`old` must be unique. On failure, return the match count and the nearest lines, not a generic “edit failed.”

Patch grammar, for models that were trained on it:

```text
*** Begin Patch
*** Update File: src/app.ts
@@
- old
+ new
*** End Patch
```

Apply with a real patcher. If it fails, return the hunk error. Do not fall back to a second hidden rewrite.

Creating a file is an edit whose `old` is empty, or a `create` flag. Deleting is a tool of its own, `delete_file`, always requiring approval.

### `run_terminal`

```json
{
  "command": "npm test",
  "cwd": "packages/app",
  "timeout_ms": 120000
}
```

- One command per call in the first version. Batching and heredoc coalescing can follow once single commands are solid.
- Stream output to the host. The model receives the tail if the output exceeds the cap, plus the exit code.
- Default timeout 120 seconds. The model may request longer, up to a host max.
- Long-running processes (dev servers) return once they print a ready line or the timeout hits, and stay in a session the model can read later. The workbench already has get-terminal-output and kill-terminal tools; the runtime should use those host capabilities.
- Working directory must stay inside the workspace unless the user approved that root during this session.

### `ask_user`

```json
{
  "questions": [
    {
      "id": "storage",
      "prompt": "Where should sessions be stored?",
      "options": ["workspace file", "user profile"]
    }
  ]
}
```

The model keeps working on unrelated reads while the UI waits, if the host can merge the answer at the next boundary. The first Teenva version may block the run on the answer. That is acceptable. Do not let the model invent the user’s answer.

### `todo_write`

Replace the whole list each call: `[{ "id", "content", "status": "pending|in_progress|done" }]`. One item in progress. The host renders it. The list is in the session, and a short copy is in the prompt so compaction does not erase the plan.

### `load_skill`

`{ "name": "migrations" }` returns that skill’s markdown, capped. Unknown name returns the catalog again.

### `finish`

```json
{ "summary": "Added session files and a resume test.", "files": ["src/session.ts"] }
```

The runtime checks that every path in `files` was actually written or already present. A `finish` that names a file the agent never touched is a tool error, not the end of the run.

### `present_plan` (plan mode only)

Ends the turn. The host shows the plan and an Approve button. Approval is a user message, which the runtime treats as the switch to agent mode. The model must not switch itself in the same turn it presents the plan. Models otherwise approve their own plan.

## Mode matrix

|  | Ask | Plan | Agent | Debug |
| --- | --- | --- | --- | --- |
| read, search, fetch | yes | yes | yes | yes |
| terminal | no | read-only allowlist | yes | yes |
| edit, delete | no | no | yes | yes |
| browser | no | no | if enabled | if enabled |
| subagent | no | read-only subagent | yes | yes |
| how a turn ends | prose answer | `present_plan` | `finish` | `finish` after temporary logs are removed |

### Read-only terminal allowlist

Allow in plan mode, by the first token and a denylist, not by a prose instruction:

- Allowed families: `ls`, `rg`, `grep`, `find`, `cat`, `git status`, `git diff`, `git log`, `git show`, package-manager `--version` and `list` / `ls`.
- Denied even if prefixed with an allowed word: `rm`, `mv`, `cp`, `tee`, `dd`, `sed -i`, `git commit`, `git push`, `git reset`, `git checkout`, redirects (`>` and `>>`), `npm install`, `pnpm add`, `pip install`, `docker`, `kubectl apply`.

A command guard is this backstop. Implement the denylist in the runtime and test it with the obvious bypasses (`bash -c "rm -rf x"`, `git -C repo checkout`, `npm test && rm x`). When unsure, require approval. Plan mode never auto-approves a command the denylist does not understand.

### Debug mode prompt contract

Add this as the mode overlay, not as new tools:

1. State one hypothesis.
2. Add the smallest log or test that can falsify it.
3. Ask the user to reproduce, or run the test.
4. Make the fix.
5. Remove the temporary logs in the same run, before `finish`.

`finish` in debug mode fails validation if the diff still contains the marker the agent was told to use (for example `TEENVA_DEBUG`). That is a cheap check and it matches the mode’s promise.

## Approvals

| Action | Default |
| --- | --- |
| Read, search, fetch URL on the public web | Auto |
| Edit inside the workspace | Auto if the user enabled auto-approve for the session, otherwise confirm the first edit of the run and then continue |
| Edit outside the workspace | Always confirm. Remember the chosen root for the session only. |
| Terminal on the allowlist (`npm test`, `git status`, typecheck) | Auto |
| Terminal that mutates (`install`, `reset`, `push`, `rm`) | Always confirm |
| Delete file | Always confirm |
| MCP tool | Follow the server’s annotation if it has one; otherwise confirm |
| `present_plan` approval | Always a button |

The host renders the card. The runtime is the source of the decision. “YOLO” is a session flag that auto-approves workspace edits and allowlisted commands, and still confirms deletes, pushes, and out-of-workspace paths.

### Workspace boundary for terminal commands: shell-AST pass (6.4.F3, part 1)

The terminal guard (`commandBoundaryReason`) is a static guard, not a sandbox. Before it judges a command it parses it (`teenva-agent/src/shell-parse.ts`) and walks the tree (`shell-ast.ts`) with a small interpreter that never runs anything. It tracks the working directory (`cd`, `pushd`, `popd`, subshell scope) and the variables the command string sets (`DIR=/etc; rm -rf $DIR`, `export`, `X=a cmd`, `for` lists), and resolves `HOME`, `PWD`, `OLDPWD`, `TMPDIR`, `USER`, `~`, `${VAR}`, `${VAR:-default}`, brace lists, and `$(...)`/backticks whose inner command is `pwd`, `dirname`, `basename`, `realpath`, `readlink -f`, `echo` of literals, or `git rev-parse --show-toplevel`. Quote and escape tricks (`r""m`, `\rm`) and wrappers (`command`, `env`, `sudo`, `nice`, `time`, `nohup`, `timeout`) are looked through. It also recurses into `eval`, `sh|bash|zsh|dash -c`, here-docs and `echo ... | sh`, `find -exec/-execdir/-delete`, and `xargs`.

A write-capable command (`rm mv cp mkdir touch ln install dd tee truncate chmod chown sed -i perl -i rsync tar unzip curl -o wget git clone/init/worktree/-C patch` and redirects) whose target resolves outside the workspace is blocked. A target the pass cannot resolve (an unknown variable, an unreadable substitution) is also blocked, with a reason that says to use a literal path inside the workspace. The same unresolved word in a read position (`echo $X`, `cat $X`, `ls "$X"`) is allowed. `curl ... | sh` and `eval "$X"` are blocked. `xargs <writer>` is allowed only when its stdin comes from `find`, `ls`, `git ls-files`, or `grep -l` limited to workspace paths, or from a literal `echo`.

Not covered: a program that writes by itself (`make`, `npm run`, a binary, a script the model did not write this session), symlinks and `..` through symlinks, a command name held in a variable, `source x.sh` (scripts the model wrote are judged separately, below), functions defined and called across separate commands, word splitting of an unquoted variable that holds several paths, `cd -` and a `cd` to an unknown directory (later relative writes are then blocked), globs that expand outside the workspace, and a dynamic word that only has a known workspace prefix (`dist/$X` is allowed). A command the parser cannot read keeps the older text heuristics and is blocked only when it mixes a write word with `$`, a backtick, or `eval`. Set `TEENVA_SHELL_AST=0` to turn the pass off.

### Scripts the agent writes and then runs (6.4.F3, written-then-run scan)

The workspace boundary guard also judges the text of a script the model wrote, before a terminal command runs it. The editor loop keeps a bounded ledger (64 scripts, 200 KB each, in memory) of script text from `create_file`, `replace_string_in_file`, `multi_replace_string_in_file`, `insert_edit_into_file`, `apply_patch`, and from terminal commands that write a file with a literal heredoc, `echo`/`printf` redirect, or `tee` (`.sh .bash .zsh .py .js .mjs .cjs .ts .rb .pl .php`, or a shebang). When a terminal command runs such a file (`bash|sh|zsh x.sh`, `./x.sh`, `source x.sh`, `python|python3 x.py`, `node`, `ruby`, `perl`, `php`, also after `cd dir &&`) or an inline program (`python -c`, `node -e`, `perl -e`, `ruby -e`, `php -r`), the text is judged. Shell scripts go through the shell command check. Python, Node, Ruby, Perl and PHP go through a text scan (`teenva-agent/src/script-scan.ts`) that finds file write, delete, move, mkdir and shell-exec calls and checks their targets. A write outside the workspace, or to a path the scan cannot work out, blocks the run with the script name, the call and line, and the fix (use a literal path inside the workspace, or tell the user to run it).

Rules that keep false positives low: only what the model wrote this session is scanned through the ledger. Scripts that only read, print, compute, or write inside the workspace pass, including relative paths and paths built from `__file__`, `__dirname`, or the current directory. The temp directory counts as outside the workspace, like the rest of the guard. Switch it off with `teenva.agent.guards.scriptScan: false` or the environment variable `TEENVA_SCRIPT_SCAN=0`.

Component reuse: when `create_file` (or an `apply_patch` that adds a file) creates a `.tsx`, `.jsx`, `.svelte` or `.vue` component whose name is close to one already in the code index (`Btn`/`Button`, `Modal`/`Dialog`, `Card`/`Panel`, `Input`/`TextField`, and similar props), the first attempt is refused once with up to 3 candidates (path:line, props, importers). Repeating the same create goes through. Tests, stories and mocks are never blocked, and nothing is blocked when the index holds no components or cannot be read in 2.5 seconds. Switch: `teenva.agent.guards.componentReuse` (default on) or `TEENVA_COMPONENT_REUSE=0`. The pure `reuseNudge(path, content, catalog)` in `components.ts` is what a standalone host can call; the standalone `runAgent` does not wire it yet (the harness `edit` tool has no component catalog).

This is a static text scan, not a sandbox. It does not see obfuscated or encoded code (base64, `eval`, string building it cannot follow), code fetched at run time, other modules a script imports, binaries, or a script written by another tool or in an earlier session (the ledger is memory only). Edits that change only part of a file are judged by reading the whole file from disk. Terminal commands the editor loop records use the workspace root as the directory; the terminal guard records again with the terminal's real directory.

## Hooks

Support these event names so a team can script policy without forking the agent:

`agent_start`, `agent_end`, `agent_abort`, `agent_error`, `prompt_submit`, `tool_call`, `tool_result`, `pre_compact`, `session_shutdown`.

A hook is a program in `.teenva/hooks/<EventName>` receiving JSON on stdin. It returns JSON: `{ "action": "allow" | "block" | "inject", "message": "..." }`. Timeout 5 seconds. A crashing hook is “allow” plus a warning, except `tool_call` hooks the user marked required, which fail closed.

Use hooks for team policy (no `git push`, redact a secret pattern). Do not use hooks to implement the plan-mode denylist. That denylist has to work with zero user setup.

## Checkpoints

Before the first mutating tool of a run, the host copies the dirty state. The workbench editing timeline is the right UI. The runtime only needs `checkpoint()` and `restore(id)`.

Restore reverts files and leaves the transcript. The user can then send “try a different approach” without losing the explanation of the failed one.

Implementation options, in order of preference for the editor host:

1. The existing chat editing snapshot, if it can restore a whole run and not only one file.
2. A git ref or stash in a private ref namespace (`refs/teenva/checkpoints/<session>/<n>`), so a CLI host can restore too.

Do not `git reset` the user’s branch.

A checkpoint holds files only. In the editor, terminal commands run after it are recorded in the checkpoint ledger (`checkpointLedger.ts`, `src/side-effects.ts`). A restore then warns: "Restored N files. These terminal commands ran after the checkpoint and were NOT reverted: ..." for package installs, migrations, builds, generators, git operations and file writes, and lists new files (bounded scan, `node_modules`, `dist`, `.git` skipped) that are not in the snapshot. It is a warning only. Nothing outside the snapshot is deleted. Switch: `teenva.agent.guards.checkpointSideEffects` (default on).

## Subagents

`task` arguments: `prompt`, `profile` (`explore` or `edit`), `readonly`.

- `explore` gets read and search only, a smaller turn budget, and a cheaper model if the router has one.
- `edit` gets a worktree when the host can make one, otherwise it edits the same tree and the parent must not edit those files until it returns. Refusing to run two writers on one tree is the right default.
- The child does not see the parent’s full transcript. It sees the prompt the parent wrote. This is the main reason subagents save context.

## Browser

Expose one tool, `browser`, with an `action` enum (`open`, `snapshot`, `screenshot`, `click`, `type`, `navigate`). Implement it by calling the workbench Playwright tools that already exist. A vision-incapable model may `snapshot` (accessibility tree text) and may not `screenshot`. The current Teenva model is vision-incapable, so screenshots would be wasted tokens even if the tool returned them.

## Secrets

- Do not put tool output that matches a high-entropy assignment (`api_key`, `secret`, `token`, `password`) into the transcript in full. Replace the value, keep the key name.
- The model endpoint should be called with the user’s key from the OS keychain, the way the setup flow should already store provider keys. Do not write the key into the session file.
- Logs for telemetry omit paths and command text. Counts and kinds only.

## Test list for this spec

The runtime is not done until these pass without the editor:

- A plan-mode `rm` and a plan-mode `bash -c "rm …"` return a tool error and do not touch disk.
- The 5th identical `read_files` stops the run.
- A stub model that always hits the output cap stops after 3 nudges.
- A stub model that returns a 500 twice then succeeds still finishes.
- An overflow error compacts and retries once, and the latest user message is still present.
- `edit` with a non-unique `old` does not change the file and returns the match count.
- `finish` naming an untouched file does not end the run.
- Debug `finish` with `TEENVA_DEBUG` still in the diff does not end the run.
- Restore puts files back and keeps the transcript.
