---
name: agent-customization
user-invocable: false
description: 'Create, update or fix the files that guide this agent: AGENTS.md, rules, skills, custom agents, prompt files and hooks. Load when the user wants to save a coding preference, or asks why one of these files is not picked up.'
---

# Agent customization

## Choose the file

| Need | File |
| --- | --- |
| Applies to every task in the project | `AGENTS.md` in the root |
| Applies to some files only | Rule: `.teenva/rules/<name>.md` |
| A workflow for one kind of task | Skill: `.agents/skills/<name>/SKILL.md` |
| A helper with its own instructions | Custom agent: `.teenva/agents/<name>.md` |
| A saved request the user runs with `/name` | Prompt: `.github/prompts/<name>.prompt.md` |
| Something that must always happen or be blocked | Hook: `.teenva/hooks.json` |

Update an existing file that covers the subject instead of adding a second one. Files outside the workspace cannot be written from here. For a personal file, give the user the path and the content.

## Writing

- Keep only lines that change what the agent does. Link to existing docs instead of copying them.
- Put front matter between `---` lines, use spaces, and quote a value that contains a colon.
- The description decides when a skill or agent is used. Say what it does and when to use it, with the words a user would type.

## AGENTS.md and rules

Cover build and test commands, structure, and conventions that differ from common practice. Keep each file under 4,000 characters, because longer ones are cut.

A rule without front matter applies to every task. To limit it to some files, add `globs`:

```markdown
---
globs: src/api/**/*.ts, src/routes/**/*.ts
---
Validate request bodies with the shared schema helpers.
```

## Skills

Use the same name for the folder and `name`, in lowercase with hyphens. If they differ, the folder name is used. A skill without a `description` is not offered to the agent.

```markdown
---
name: release-notes
description: 'Write release notes from merged changes. Use when the user asks for release notes or a changelog.'
---
1. First step
2. Second step
```

Put long reference text or scripts in the same folder and link to them with `./`. Add `disable-model-invocation: true` if only the user should start it.

## Custom agents

`name` is required, and the agent is chosen by its `description`. Keep each on one line. The text below them is the agent's instructions, up to 8,000 characters. The agent does not see this conversation.

```markdown
---
name: api-reviewer
description: 'Reviews API changes for breaking changes. Use after editing routes.'
---
Compare the changed routes with their callers. Report each breaking change with file and line. Do not edit files.
```

If the user wants to pick the agent in the chat menu or limit its tools, use `.github/agents/<name>.agent.md` instead, with `tools: [read, search]` in the front matter. Other tool names are `edit`, `execute`, `web`, `agent` and `todo`.

## Prompts

```markdown
---
description: 'Generate tests for the selected code'
argument-hint: 'What to test'
---
Write tests for the given code. Follow the test style already in the project.
```

## Hooks

```json
{
  "hooks": {
    "PreToolUse": [
      { "command": "node .teenva/hooks/check-command.js", "matcher": "run_in_terminal", "failClosed": true }
    ]
  }
}
```

- Events: `TaskStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `beforeReadFile`, `afterFileEdit`, `subagentStart`, `subagentStop`, `PreCompact`, `TaskComplete`.
- `command` runs a script inside the workspace, directly or with `node`, `python3` or `bash`. It has 5 seconds.
- `matcher` is text to find in the tool name, command or path, or a pattern written as `/pattern/`.
- The script reads JSON from standard input with `event`, `tool`, `path` and `command`. It prints `{"action": "allow"}`, or `block` or `inject` with a `message`. `block` can stop only `TaskStart`, `UserPromptSubmit`, `PreToolUse`, `beforeReadFile` and `subagentStart`.
- `failClosed: true` blocks the action when the command cannot start, times out or prints invalid JSON. A script that crashes or prints nothing still allows it, so catch errors and print `block`.

## Check

Confirm the path, the front matter and the matching names. For a hook, run the script once with sample input.
