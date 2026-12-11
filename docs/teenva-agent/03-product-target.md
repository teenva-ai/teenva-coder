# Product target

What Teenva is building, independent of any other editor. The workbench already has Ask, Edit, and Agent. The gap is what happens after the user asks for more: a model that edits well, a machine the agent can use, and a review surface the user trusts.

## The product

- An agent that turns a request into code, can run on its own machine, and can work in parallel, then stop on a diff for review.
- The same agent available in the editor, in the terminal, and later from Slack or a pull request.
- The user picks Teenva’s model or a bring-your-own endpoint (OpenAI-compatible, Anthropic, Ollama).
- A long run is allowed only after a single local run is trustworthy.

## Editor behavior

### Tab

A low-latency edit model predicts the next edit, often several lines. It uses recent edits, the local syntax scope, and project patterns. Accept, dismiss, and accept a word at a time. After a rename, the next jump can offer the related edit. Users can disable it per language.

This is not chat. The inline-completion UI can show ghost text. Tab must not go through the agent loop.

### Agent

The agent proposes a multi-file diff for review, then loops: terminal, tests, MCP, and “keep going until the check is green.” Destructive commands require approval. Tests and read-only commands can auto-approve.

### Modes

| Mode | Contract |
| --- | --- |
| Agent | Edit, run commands, use the enabled tools. Default. |
| Plan | Research, ask questions, write a plan, wait. |
| Ask | Read and answer. No edits. |
| Debug | Hypothesis, add logs, ask the user to reproduce, fix, remove the logs. |

Debug is a prompt-and-tool profile, not a new runtime.

### Steering a live run

While the agent works, a queued message waits. Sending it now delivers the note at the next tool boundary so in-flight work is not cut off.

### Rules

| Location | Scope |
| --- | --- |
| `AGENTS.md` | Project instructions, including nested files for subtrees |
| `.teenva/rules/*.md` | Rules with an apply mode |
| User rules | Every project for that user |

Apply modes: always, when the agent decides the rule is relevant, only for matching files, or only when mentioned. Keep rules short, point at example files, and add a rule only after the agent repeats a mistake.

Automations wake on schedules and, later, on Slack or GitHub. An optional `.teenva/memories.md` is the notepad the agent reads and writes between runs.

### Plugins and skills

A plugin can bundle rules, skills, agents, commands, MCP servers, and hooks. Skills are invoked with `/skill-name`. Skills marked user-invoked do not run because the chat merely mentioned them.

## Interaction bar

- Instructions, tools, and a model, with the tool list and prompt tuned per model.
- File and folder search, web fetch, read files including images when vision is on, edit files, shell, and browser tools where the host has them.
- Checkpoints are local snapshots before large edits. Restore rolls files back and leaves the transcript. Git stays the permanent history.
- `/goal` is a long-lived objective the agent keeps working until the checklist matches the tree.
- Conversation search over local transcripts.

## What to build around a model Teenva controls

1. A fast edit model in the typing loop, separate from the chat model.
2. An agent loop that can run for a long time, on a machine that is not the user’s laptop, with a diff at the end.
3. Rules, skills, and memories as files, with explicit apply modes.
4. Evals, so behavior is testable.
5. Review UX: per-file diffs, checkpoints, a review pass, and a human gate before anything is shared or deployed.
6. Presence in the terminal, then Slack and GitHub, only after the local agent is good.

Items 1–5 are Teenva systems. Item 6 is distribution and should wait.
