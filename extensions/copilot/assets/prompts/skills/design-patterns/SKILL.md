---
name: design-patterns
description: Choose or apply a design pattern (factory, strategy, adapter, observer, repository, decorator, and similar). Load when the user asks which pattern to use, wants to remove a type switch or tangled conditionals, or wants code made extensible, testable or decoupled.
argument-hint: The problem the pattern should solve
---

# Design patterns

A pattern is a last step, not a goal. Use one only to remove a concrete problem you can name.

## Procedure
1. Name the problem in one sentence: what varies, what must stay stable, what hurts today (a switch that grows, a hard dependency in tests, duplicated setup).
2. Detect what the repo already uses. Call `repo_intel` with `kind: architecture`, then `kind: symbols` if available, and `search` for names ending in Factory, Strategy, Adapter, Provider, Repository, Handler, Listener, Builder. If `repo_intel` is unavailable, use `search` alone. Read one existing example.
3. Prefer the repo's existing pattern when it fits. Follow its naming, folder and error handling.
4. Otherwise choose the simplest option that works, in this order: a plain function, a function parameter, a lookup table (map of key to function), an interface plus implementations, then a named pattern.
5. For guidance, call `best_practices` with `topic: design-patterns`. If it is missing or empty, rely on step 2 and say so in one line.

## When NOT to use a pattern
- One implementation and no second one planned: no interface, no factory.
- Fewer than three cases: an `if` is clearer than Strategy.
- A pattern that adds more files than the problem has lines.
- Inheritance for reuse: use composition or a helper function.
- A singleton for convenience: pass the dependency in.

## Output
- **Problem**: one sentence.
- **Already in repo**: patterns found, with file paths, or "none".
- **Choice**: the pattern and the reason it is the simplest fit; one line on the alternative rejected.
- **Minimal shape**: the smallest code skeleton (interface or function signature, one implementation, the call site) in the repo's language and style. No more than about 25 lines.
- **Migration**: the steps to move existing code, each keeping tests green.
- **Cost**: what the pattern adds (files, indirection) so the user can decline it.
