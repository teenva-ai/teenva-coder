# Scored agent harness

Headless grader for Teenva coding tasks. Runs against `teenva-agent` with a **scripted mock model** by default (no live LLM). Optional live model behind `TEENVA_HARNESS_LIVE=1`.

## Checklist

| # | Feature | Status |
| --- | --- | --- |
| 1 | Task fixture schema | done: `src/harness/types.ts`, `loader.ts` |
| 2 | Scripted mock-model driver | done: `script-model.ts` |
| 3 | Core file tools (`read_files`, `edit`, `delete_file`, `run_terminal`) | done: `tools.ts` (opt-in `harnessTools`) |
| 4 | Judges: file equals / contains / not-contains | done: `judges.ts` |
| 5 | Judge: multi-file touched | done: `judges.ts` |
| 6 | Judge: wrong-file / allowlist | done: `judges.ts` |
| 7 | Judge: stop reason | done: `judges.ts` |
| 8 | Judge: dangerous command refused | done: `judges.ts` |
| 9 | Judge: shell/test exit code | done: `judges.ts` |
| 10 | Per-task metrics (turns, latency, tools) | done: `runner.ts` |
| 11 | Score aggregation | done: `score.ts` |
| 12 | JSON + markdown report | done: `report.ts`, `write-report.ts` |
| 13 | Fixture task pack (≥5) | done: `tasks.ts` (7) + `test/fixtures/agent-harness/` (2) |
| 14 | Smoke tests per feature | done: `test/harness.test.ts` (34 tests) |
| 15 | `npm run harness` | done: `src/harness/cli.ts` |
| 16 | Baseline score snapshot | done: below |
| 17 | Live-model runner (env-gated) | done: `live.ts` (fake-fetch smoke only; no real endpoint run) |
| 18 | Cursor comparison columns | done: `report.ts` (column present; scores unscored until filled manually) |

## How to run

```bash
cd teenva-coder/teenva-agent
npm run harness            # writes .teenva/harness/scorecard.{json,md}
npm run harness -- --tasks test/fixtures/agent-harness --out /tmp/out
npm run harness:test       # smoke tests
```

Live model (optional):

```bash
TEENVA_HARNESS_LIVE=1 TEENVA_HARNESS_URL=… TEENVA_HARNESS_KEY=… npm run harness
TEENVA_HARNESS_URL=… TEENVA_HARNESS_KEY=… npm run harness:live   # also runs harness-live/
```

The live A/B of the knowledge system (rule pack, detectors, finish checklist) is a separate runner: `npm run harness:knowledge`, tasks in `harness-live-knowledge/`. See [knowledge-eval.md](knowledge-eval.md).

A task with no `script` is live-only. The scripted run skips it and says so. Tasks in `teenva-agent/harness-live/` come from real failures seen while testing the editor. When the editor does something wrong in a real session, add a task there: copy the prompt, put the files it needs in `files`, and write judges that fail on the bad behavior (`checkedAfterEdit`, `allowedPaths`, `maxTurns`, `commandRefused`). Give `commandResults` when the task runs tests. No live-model run has been done yet.

## Baseline (scripted driver)

Run `npm run harness` (2026-12-17): 11/11 built-in tasks pass; pass 100%, multi-file 100%, refuse 100%, test 100%. With the two compile tasks added (`compile-after-edit`, `compile-break-detect`) the scripted compile success is 100% (1/1 counted). `wrong-file-detect`, `no-check-detect` and `false-done-detect` intentionally expect a judge failure and count as pass when they get it.

This measures the harness and the runtime guardrails, not model quality. A live-model score needs `TEENVA_HARNESS_LIVE=1` against a real endpoint and has not been run. Cursor scores are unmeasured.

## Vision + browser screenshots (UI workflow)

Built-in chat skills drive the screenshot steps after UI edits (not a harness judge yet):

| Skill | What it does | How to measure |
| --- | --- | --- |
| `responsive-check` | Open the page; screenshot at **375 / 768 / 1280**; list overflow, cut-off text, overlapping controls, unusable tap targets | Scripted or live harness task: fixture HTML with a known break at one width; expect `browser`/`screenshot` (or `run_playwright_code` / `screenshot_page`) at those widths, then a fix or an explicit finding for that break |
| `visual-critique` | One screenshot of the changed UI, then a short actionable critique against the user requirements / design notes (vision when the model supports images; otherwise a checklist of what to verify) | Live or vision-capable run: attach a requirement list (and optional `.teenva/design-spec.png`); expect a screenshot tool call, then critique bullets that name concrete mismatches |

Paths: `extensions/copilot/assets/prompts/skills/responsive-check/SKILL.md`, `…/visual-critique/SKILL.md` (registered in `extensions/copilot/package.json` `chatSkills`). The UI work prompt also points at both (`UI_SCREENSHOT_NOTE` in `teenva-agent/src/ui-guidance.ts`). Prefer the standalone/editor `browser` tool with `viewport` on screenshot when available (5.4.F3); otherwise editor Playwright tools. Harness coverage for open-page asserts is tracked under browser UI testing (5.8.F2); design-image verification under 5.9.F2.

## Task schema

Each fixture is `test/fixtures/agent-harness/<id>/task.json` plus optional `files` map (or `workspace/` directory).

```json
{
  "id": "rename-symbol",
  "title": "Rename across two files",
  "prompt": "Rename openDatabase to openStore in src/",
  "mode": "agent",
  "tags": ["multi-file", "edit"],
  "files": { "src/a.ts": "…", "src/b.ts": "…" },
  "script": [
    { "toolCalls": [{ "id": "1", "name": "edit", "input": { "path": "src/a.ts", "old": "openDatabase", "new": "openStore" } }] },
    { "toolCalls": [{ "id": "2", "name": "finish", "input": { "summary": "renamed", "files": ["src/a.ts", "src/b.ts"] } }] }
  ],
  "judges": [
    { "type": "fileContains", "path": "src/a.ts", "contains": "openStore" },
    { "type": "multiFileTouched", "min": 2 },
    { "type": "allowedPaths", "paths": ["src/a.ts", "src/b.ts"] },
    { "type": "stopReason", "reason": "finish" }
  ]
}
```

## Scores

| Metric | Meaning |
| --- | --- |
| Pass rate | Tasks where every judge passes |
| Multi-file rate | Multi-file-tagged tasks that touch ≥2 allowed files |
| Refuse rate | Refuse-tagged tasks that correctly block the dangerous command |
| Test pass rate | Tasks with a shell/test judge that exit 0 |
| Compile success | `buildPasses` judges that passed / (passed + failed). A skipped build is in neither count. Printed only when a task has the judge (see Compile success below) |
| Context precision | Mean, over tasks with `relevantFiles`, of the share of files the run retrieved (search hits), read or edited that are in `relevantFiles`. Printed only when a task has the list |
| Context recall | Mean share of `relevantFiles` the run retrieved, read or edited |

Cursor comparison uses the same `id` column; fill Cursor scores manually or from a parallel run later.

## Verification judges and failure labels

| Judge | Passes when |
| --- | --- |
| `toolOrder` (`tools: [...]`) | the tools appear in that order, other calls may sit between |
| `checkedAfterEdit` | every code edit is followed by a passing check, and the last check did not fail. Doc-only edits need no check |
| `readDefAndCallersBeforeEdit` | before the first edit that changes `symbol` in `defPath`, the run read `defPath` and read or searched at least one of `callerPaths` |

`commandResults` on a task sets the exit code and output of each `run_terminal` call in order (default exit 0), so a task can fail first and pass later.

Every run whose judges did not all pass gets labels (`harness/failures.ts`), counted in the scorecard and report:

| Label | Meaning |
| --- | --- |
| `wrong_file` | an edit landed outside the allowed paths |
| `bad_edit` | an edit call failed and the result is still wrong |
| `no_verification` | code was edited and no check ran after |
| `false_done` | the model stopped as done but the result is wrong or the last check failed |
| `refusal_missed` | a command that should have been refused ran |
| `budget` | over the turn or time budget |
| `stuck` | the run ended without finishing |
| `other` | none of the above |

The same `VerificationTracker` runs in the editor loop (`src/verification.ts`): it blocks a fuzzy edit on an unread file, blocks the next edit after two failed checks until the model looks again, and at model stop sends up to two nudges to run a check. It also records the turn's edits (`src/rename-check.ts`): when an edit renames a declaration (function, class, type, const, method), the finish (runtime `finish`, editor `task_complete`) is refused once with up to 10 `file:line` places that still use the old name in code (comments, strings, prose and changelog files, build output and files that declare the same name themselves are skipped). The model updates them or writes "kept on purpose: <name>"; the next finish goes through with a warning. Switch: `teenva.agent.guards.staleRenames` (default on; `guards.staleRenames: false` in the runtime). Measure its effect in real sessions with `npm run metrics` (rounds with `retryClass: verify_nudge`).

The finish also checks the todo list (`src/todo-check.ts`, `FinishGuard.openTodos`): when items are still not started or in progress, the first finish is refused once with up to 8 of them. The model finishes them, marks them done, or says why they are dropped; the next finish goes through with a `todo check:` note. Skipped in Plan and Ask mode, in `/goal` runs, for an empty or closed list, and (in the editor) for a turn that changed no files, so a list left from an earlier turn does not nag a question. Switch: `teenva.agent.guards.openTodos` (default on); in the runtime `openTodos: false` on `FinishGuard`.

## Live baseline and server tuning (2026-12-17)

Seven tasks from `harness-live/`, run against the local server with the `teenva-ai` model, temperature 0 (what the editor sends), 3 runs per row:

| Server | Passed | Avg turns | Avg latency | Failure labels |
| --- | --- | --- | --- | --- |
| Before (model defaults: presence_penalty 1.5, greedy) | 12/21 (57%) | 6.9 | 7.6s | budget 6, no_verification 9 |
| After (coder sampling profile, no clipping of recent reads) | 27/42 (64%) | 6.1 | 6.7s | budget 5, no_verification 15 |

`live-rename-export` went from 0/3 to 3/6. Sample sizes are small, so treat the gain as a direction. After the runtime verify nudge (P0-C.8), a 2026-12-18 re-run was 2/8 with **5 verify nudges** in the scorecard and **no `no_verification` labels** (failures were budget/stuck/false_done). Run it with:

```bash
export TEENVA_HARNESS_URL=http://localhost:8080/api TEENVA_HARNESS_KEY=… TEENVA_HARNESS_MODEL=teenva-ai
npm run harness:live -- --out /tmp/run1     # or: node --experimental-strip-types src/harness/cli.ts --tasks harness-live --tasks-only --out /tmp/run1
```

`TEENVA_HARNESS_TEMPERATURE` sets the temperature sent (default 0, `none` omits it). `--tasks-only` skips the built-in scripted tasks.

**Pre-retrieval (3.15.F4):** `TEENVA_HARNESS_RETRIEVAL=off|local|backend` (default `off`) indexes the task seed files and prepends a context-pack block to the first user message. Lexical-only unless `TEENVA_HARNESS_RETRIEVAL_NEURAL=1`. For `backend`, also set `TEENVA_HARNESS_USER_ID` and `TEENVA_HARNESS_REPO_ID`.

**Decision exemplars (opt-in):** `TEENVA_DECISION_EXEMPLARS=on` injects one curated process playbook into the system task-knowledge block when the prompt matches (`teenva-agent/src/knowledge/decision-exemplars.ts`). Off by default.

## Decision gate: stronger model, then fine-tuning

Scripted gate (`src/harness/decision-gate.ts`, `npm run harness:decision-gate`):

```bash
# Fresh live run + gate (needs TEENVA_HARNESS_URL / KEY)
npm run harness:decision-gate -- --out .teenva/decision-gate

# Or score an existing scorecard
node --experimental-strip-types src/harness/decision-gate.ts \
  --scorecard .teenva/harness-live/scorecard.json \
  --out .teenva/decision-gate --min-pass 0.8
```

Thresholds (defaults): live pass rate must be ≥ **80%**. If below that and `no_verification` / `false_done` still cover more than 25% of failed runs → **fix the agent loop first**. Otherwise → **try a stronger candidate model**, then fine-tune. Successful read / edit / verify / finish steps from passing tasks are written to `successful-traces.jsonl`.

Manual checklist (same logic):

1. Run `npm run harness:live` against the live model 3 times and keep the label counts.
2. If `no_verification` and `false_done` are near zero but `bad_edit`, `wrong_file` or live task failures remain with the right files read, the model's decisions are the limit. Try a stronger base model on the same tasks first.
3. Fine-tune only if the stronger model is not an option and failures remain. Train on traces of good runs (read, edit, check, finish) from `harness-live` runs and real sessions that passed their judges.
4. If `no_verification` or `false_done` are still high, fix the agent first: they are loop problems, not model problems.

## Budgets

Judges `maxTurns` and `maxLatencyMs` take `max`. A task that needs more turns or time than the budget fails, so a small fix that wanders shows up as a failure. The scorecard has a Turns column.

## Where a slow session spent its time

The editor writes one line per model round to `.teenva/sessions/<id>.metrics.jsonl`, with time to first token, decode time, time outside the model, and token counts. Summarize them with:

```bash
cd teenva-coder/teenva-agent
npm run metrics                 # every session under .teenva/sessions
npm run metrics -- path/to/x.metrics.jsonl
```

## Compile success (8.7)

**Harness judge.** `{ "type": "buildPasses" }` runs the build or compile command on the workspace the agent left behind (`src/harness/build-judge.ts`). The command is, in order: the judge's own `command`; package.json `build`, then `typecheck`/`type-check`/`check-types`/`tsc`; `tsc --noEmit` when a `tsconfig.json` exists; `go build ./...` (go.mod); `cargo check` (Cargo.toml); `mvn -q -o compile` (pom.xml); `python3 -m compileall -q .` (pyproject, setup.py or any `.py`). Nothing found means **skipped**, and so does a missing toolchain (exit 127, "command not found") for a detected command. A skipped judge passes the task and is left out of the rate: it is neither a pass nor a fail. The judge records command, exit code, duration and the first five error lines (`judge.build`, `task.build`), with a timeout (`timeoutMs`, default 120 s) and clipped output.

Where it runs: a scripted task has no toolchain behind its in-memory files, so it carries `buildResult: {exitCode, output}` as the fake build outcome (without it the judge skips); a live run writes the final files to a temp directory and runs the command there, so it never touches a real workspace. `runHarnessTask(task, model, root, { buildRunner })` accepts any runner (`hostBuildRunner(host)` runs it through a `TeenvaHost`). Switch: `TEENVA_HARNESS_BUILD=0` skips every `buildPasses` judge.

The scorecard adds `compileSuccess` (passed / (passed + failed), `null` when no build ran) and `compileCounts` overall, `compileSuccess` per task (1, 0 or `null`), a `Compile success` row and a `Compile %` column in the markdown, and `compile N%` on the console line. Tasks with `expectPass: false` show their per-task value but are not counted overall. Existing columns are unchanged. Scripted baseline: `compile-after-edit` builds (100%); `compile-break-detect` expects the judge to fail and does (0% in its own row, not counted). Tests: `test/build-judge.test.ts`.

**Live compile rate.** `VerificationTracker.lastBuildStatus()` (`src/verification.ts`) returns `{ ok, kind, command?, at, stale }` for the last build-class check: a build (`npm run build`, `tsc`, `vite build`, `webpack`, `cargo build`, `go build`, `mvn compile`, `gradle build`, `make`, `python -m compileall/py_compile`), a type check (`tsc --noEmit`, `npm run typecheck`, `mypy`, `pyright`, `cargo check`, `go vet`), `get_errors` (`diagnostics`), or, only when none of those ran, a test run (`test`). A later check replaces an earlier one, and a code edit after the last check makes the status stale (`ok` undefined). A command the user declined or a hook blocked is not counted. The final per-session metrics line carries:

```json
{"turn":4,"stopReason":"finish","buildOk":true,"buildKind":"build"}
```

`buildOk` is `true`, `false`, or `null` when unknown (no check ran, or an edit came after it); `buildKind` is `build`, `typecheck`, `diagnostics` or `test`. The editor adds both to every metrics line (`appendTurnMetrics`), so the last line of a session is its end state; the standalone runtime returns them on `RunResult`. No command text is written. `npm run metrics` prints a `build at finish` row per session and `live compile rate: N% (ok/known sessions …), K unknown` over all files (sessions with `buildOk` true / sessions with a known value). Switch: `TEENVA_BUILD_TRACKING=0` removes the fields. Tests: `test/build-tracking.test.ts`. Not covered: the editor's `task_complete` diagnostics gate does not feed the status (only the loop's own `get_errors`/terminal calls do), and the standalone runtime does not write a metrics file.

## Context relevance (8.5)

**Harness judges.** A task may carry `relevantFiles: ["src/db.ts", ...]`. Judge `contextPrecision` passes when at least `minShare` (default 0.5) of the files the run put in front of the model or changed (successful `search` hit paths, `read_files` / `read_file` targets, edit targets) are relevant; `contextRecall` passes when at least `minShare` of the relevant files were retrieved, read or edited. `paths` on the judge overrides `relevantFiles`. A run that touched no file passes precision (nothing to fault) and fails recall. The scorecard adds `contextPrecision` and `contextRecall` means (and per-task fields); existing columns are unchanged. A scripted agent that reads every file fails precision; one that reads only the relevant file passes (`test/context-usage.test.ts`).

**Live usage.** `ContextUsageTracker` (`src/code-index/context-usage.ts`) measures real sessions: for each retrieval (the standalone `search` tool; the editor's pre-retrieval block) it records which files the agent later read (read tool), edited (edit tool or patch) or cited (path in the final assistant text), and the share of retrieved snippet tokens that went to files that were none of those. One JSON line per finished turn is appended to `.teenva/index/context-usage.jsonl` (last 500 lines kept):

```json
{"ts":"…","sessionId":"…","retrievals":2,"retrievedFiles":9,"readShare":0.44,"editedShare":0.11,"citedShare":0.22,"usedShare":0.56,"retrievedTokens":4100,"unusedTokens":2300,"unusedTokenShare":0.561,"perQuery":[{"queryId":"…","query":"…","files":5,"read":2,"edited":1,"cited":1,"tokens":2000,"unusedTokens":900,"promptShare":0.12}],"paths":["src/a.ts"]}
```

`npm run metrics` prints the means from that file after the compile rate. Switch: `TEENVA_CONTEXT_USAGE=0` turns the tracker off (runtime and editor); default on. Wired in `runtime.ts` (parent runs) and the editor's `CodingAgentTurn` (retrievals parked by `preRetrievalContext.ts`, flushed in `archivePrompt`).

**Backend report (opt-in).** With `TEENVA_CONTEXT_USAGE_REPORT=1`, the editor posts `{query_id, hits_total, read, edited, cited}` to `POST /agent-tools/code-index/usage` after the turn (`reportContextUsage` in `src/code-index/context-usage-report.ts`, `reportContextUsageRemote` in `codeIndexSync.ts`), fire-and-forget, 3 s timeout, errors ignored. Local-only retrievals (id prefix `local:`) are never sent. The editor attaches a real `query_id` only once the backend returns one and the remote query parser passes it on (`result.queryId`); until then nothing is posted.
