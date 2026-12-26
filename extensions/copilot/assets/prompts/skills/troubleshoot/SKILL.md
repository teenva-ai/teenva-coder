---
name: troubleshoot
description: Explain unexpected agent behaviour from the session debug logs. Load when the user asks why a request was slow, why a tool or subagent was used, skipped or failed, or why a rule, skill or agent did not load.
---

# Troubleshoot

Find the cause in the logs. Do not guess. If the logs do not show a cause, say so.

Log folder: `{{VSCODE_TARGET_SESSION_LOG}}`

If several folders are listed, check each one and compare them.

## Files

- `main.jsonl`: the main log. Start here. `child_session_ref` entries name the other log files.
- `runSubagent-*.jsonl`: the work of a subagent.
- `system_prompt_*.json`: the full system prompt. `systemPromptFile` in an `llm_request` entry names the file.
- `tools_*.json`: the tools the model was offered. `toolsFile` in an `llm_request` entry names the file.
- `models.json`: the models available at the start.

Title, categorization and summarize logs are rarely useful.

## Entries

Each line is one JSON object with `ts`, `dur` (ms), `type`, `name`, `spanId`, `parentSpanId`, `status` (`ok` or `error`) and `attrs`.

| `type` | Useful `attrs` |
| --- | --- |
| `discovery` | `details`: which rules, skills and agents loaded or were skipped, and the folders searched |
| `tool_call` | `args`, `result`, `error` |
| `llm_request` | `model`, `inputTokens`, `outputTokens`, `ttft`, `error` |
| `agent_response` | `response`, `reasoning` |
| `user_message` | `content` |
| `subagent` | `agentName`, `error` |

Entries with the same `parentSpanId` belong to the same step.

## Steps

1. The logs are outside the workspace, so use `run_in_terminal`. `grep_search` cannot read them. Logs can be very large, so filter them and never print a whole file.
2. Filter by the question:
   - Errors: `grep '"status":"error"' <file>`
   - Rules, skills or agents that did not load: `grep '"type":"discovery"' <file>`
   - Tool use: `grep '"type":"tool_call"' <file>`
   - Slow steps: `jq -c 'select(.dur > 5000) | {type, name, dur}' <file>`
   - In PowerShell, use `Select-String '"status":"error"' <file>` in place of `grep`.
3. Look at the entries around the suspicious one and pick the cause the evidence supports. If there are several, put the biggest first.
4. For timeouts, 401 or 403 errors, or an unreachable model, ask the user to run **Developer: Chat Diagnostics** from the Command Palette and share the report.

## Answer

Say what happened, why, and how to fix it, in plain words. Quote an error message when it matters. Leave out log file names, entry types and the steps you took.

Example: The "testing" skill was found but not offered to the agent, because its `SKILL.md` has no `description`. Add one that says when to use the skill, then start a new chat.
