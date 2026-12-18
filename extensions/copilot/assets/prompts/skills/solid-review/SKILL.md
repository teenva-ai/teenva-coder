---
name: solid-review
description: Review code for SOLID and structure problems (single responsibility, extension, substitution, interface size, dependency direction, cohesion, coupling, size). Load when the user asks for a SOLID, design, structure, maintainability or code-quality review of files or a diff.
argument-hint: Files, directory or diff to review
---

# SOLID and structure review

Review only the code in scope (the files or diff the user named; otherwise the files changed in the working tree). Report only what you can point to at a `file:line`.

## Checks (id: what to flag)
- SRP: Split a class that has several reasons to change
- OCP: Replace a repeated type switch with variants behind one contract
- LSP: Subclasses must honor the base type's contract
- ISP: Keep interfaces small and shaped by their consumers
- DIP: Put a consumer-owned interface at I/O and vendor boundaries
- COH: Keep one abstraction level per function
- CPL: Expose a small public surface from shared packages
- SIZ: Treat function length as a signal
- DUP: Share knowledge that must change together, not lookalike code
- CNV: Match neighbours when naming files


## Procedure
1. Read the scope. Call `repo_intel` with `kind: architecture` to learn the layers and hubs; if it is unavailable, infer layers from the folder names.
2. If `repo_intel` offers `kind: quality`, use it to find large or complex files first. If not, skim by file size.
3. Apply each check to the code. Do not report a check that does not apply.
4. Optionally call `best_practices` with `topic: solid` for the wording of a fix and the rule ids behind each check (for example `DS-SOLID-001`, `CC-FUNC-003`). If it is unavailable, continue.
5. A SOLID rule is a smell, not a law. Skip a finding when following it would add indirection for a single use.

## Output
A table, ordered by severity (high, medium, low):

| Id | Severity | Location (file:line) | Evidence | Fix |
|----|----------|----------------------|----------|-----|

- Evidence quotes or names the exact construct (the switch, the import, the method) and cites the rule id when you used one, for example `[DS-SOLID-003]`.
- Fix is one concrete, behaviour-preserving change, smaller than a rewrite.
- End with at most 3 sentences: the one change that would help most, and what to leave alone.
- If nothing applies, say "No findings" and list what you checked.
- Do not edit code during a review.
