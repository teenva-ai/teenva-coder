---
name: architecture-review
description: Review or propose an architecture or a structural design decision as an ADR (context, options, decision, consequences, risks). Load when the user asks how to structure a feature or service, whether to split or merge modules, which layer owns something, or for an architecture review.
argument-hint: The decision or area to review
---

# Architecture review (ADR output)

Ground every statement in this repo. Never invent components, layers or services it does not have.

## Procedure
1. Read what exists. Call `repo_intel` with `kind: architecture` (modules, layers, entrypoints, hubs, cycles). Add `kind: endpoints`, `schema` or `packages` only if the decision touches them. If `repo_intel` is unavailable, list the top-level folders, read the manifest files and `search` to find entrypoints.
2. State what the repo already does for this concern: its layers, its naming, how similar features are built. Cite file paths.
3. Call `best_practices` with `topic: architecture` and a short query for the decision. If the tool is missing or returns nothing, continue from step 2 and general engineering judgement; say so in one line.
4. Propose only after steps 1 to 3. Prefer the smallest change that fits the existing structure. A new layer, service or dependency needs a stated reason the current ones cannot serve.

## Output: one ADR
- **Title**: the decision in one line.
- **Context**: the problem, the constraints, the relevant existing structure (file paths).
- **Options considered**: 2 to 3 options, including "keep as is" when plausible. For each: what it is, one benefit, one cost.
- **Decision**: the chosen option and the one deciding reason.
- **Consequences**: what changes, what gets easier, what gets harder, which files or modules are touched.
- **Risks**: what could go wrong, how to detect it, how to roll back.
- **Next steps**: at most 5 small steps, each verifiable.

## Rules
- Mark any claim you did not verify in the repo as an assumption.
- Flag cycles, hub files and layer violations only when `repo_intel` or the code shows them.
- Do not edit code in a review. If asked to implement, plan first, then follow the repo conventions.
- Keep the whole ADR under about 60 lines. Prefer a table for the options.
