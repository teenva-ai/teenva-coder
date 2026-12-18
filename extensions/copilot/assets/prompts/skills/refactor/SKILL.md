---
name: refactor
description: Refactor existing code safely in small test-backed steps ordered by risk. Load when the user asks to refactor, clean up, simplify, deduplicate, split a large file, rename, or reduce coupling. Slash command /refactor.
argument-hint: File, module or goal to refactor
---

# Refactor

Behaviour must not change. Work in small steps, each one verified.

## 1. Find candidates
- Call `repo_intel` with `kind: refactor` if available (duplicates, high fan-in or fan-out files, dead exports, large files). Call `kind: quality` if available. If neither exists, use `kind: architecture`, `search` for repeated code, and file sizes.
- Limit scope to the user's target. Do not touch unrelated code.

## 2. Baseline
- Find the test command (package manifest, Makefile, CI config). Run the tests for the target area. They must be green before the first step.
- No tests around the code? Add a small characterisation test that pins current behaviour first. That is step 0.

## 3. Plan
Write the plan before editing: a numbered list ordered by risk, lowest first. Each step names the files, the one change, and the test that proves it.
Low risk first: delete dead code, extract a function, rename a local. Then: move code between files, dedupe. Last: change a public signature, split a module.

## 4. Execute, one step at a time
- One behaviour-preserving change per step. No feature, no fix, no formatting churn in the same step.
- Before renaming or moving a symbol, call `find_references` (or the usages tool you have) and update every caller in the same step.
- Run the tests after the step. Green: continue. Red: revert that step's edits, say what failed, and stop or take a smaller step. Do not fix forward.
- Report a bug you notice; do not fix it inside the refactor.

## 5. Finish
- Run the full test command and the type checker or linter.
- Summarise: steps done, files changed, tests before and after, anything skipped and why.
- Optionally call `best_practices` with `topic: refactoring`; if it is unavailable, continue.
