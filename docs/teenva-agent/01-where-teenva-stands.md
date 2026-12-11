# Where Teenva AI stands

## What “Teenva AI” is in this repo

`Teenva-Code` is a VS Code fork. The coding-agent product inside it is the upstream chat workbench plus the Agent Host. Teenva-specific source is small and sits on top of that.

### The provider Teenva added

`src/vs/workbench/contrib/chat/common/teenvaAi.ts` defines a stable provider group:

| Field | Value |
| --- | --- |
| Group name | `Teenva AI` |
| Vendor | `customendpoint` |
| Model id | `teenva-ai` |
| Endpoint | `https://ai-api.teenvaai.in/api/v1/chat/completions` |
| API type | `chat-completions` |
| Tool calling | enabled |
| Vision | disabled |
| Max input tokens | 128,000 |
| Max output tokens | 16,000 |

`src/vs/workbench/contrib/chat/browser/teenvaAi/teenvaAiSetup.ts` adds the command **Teenva AI: Set Up Model**. The user picks one of four providers: the built-in Teenva endpoint, any OpenAI-compatible base URL, an Anthropic `/messages` endpoint, or a local Ollama server. No GitHub sign-in is required for that path. The built-in group is protected so it stays in the model list.

`customendpoint` is VS Code’s bring-your-own-model vendor. It registers a language model with `ILanguageModelsService`. Chat in the editor can select it and, when the model returns tool calls, the workbench tool service runs them.

### The identity string on the other path

`src/vs/platform/agentHost/node/copilot/prompts/systemMessage.ts` sets the Agent Host identity to:

> You are an AI assistant using Teenva AI SDK in VS Code.

That file imports `SystemMessageConfig` from `@microsoft/copilot-sdk` and uses `mode: 'customize'`, which keeps the Copilot SDK foundation prompt and its guardrails. The Teenva change replaces the identity section. It does not replace the agent loop, the tool executors, or the model router inside the Copilot SDK.

Some user-facing strings were renamed too. For example `chat/common/constants.ts` tells managed users to “Move to Teenva AI” when policy requires the Agent Host. That is the Copilot Agent Host experience with Teenva branding.

## Two runtimes, and the Teenva model only drives one

```text
User message
    |
    +-- Editor chat (local harness)
    |       language model = customendpoint / Teenva AI
    |       tools = workbench ILanguageModelToolsService
    |       loop = chat service in the workbench
    |
    +-- Agent Host session (the "new" agents experience)
            runtime = @microsoft/copilot-sdk
            models = Copilot account catalog, Claude, Codex, local bridges
            tools = Copilot CLI tool set + editor client tools
            Teenva endpoint is not this runtime's model
```

This split is the main reason a better prompt on `ai-api.teenvaai.in` will not, by itself, change the Agents window. The Agents window, cloud sandbox, computer use, and Copilot CLI tools run on the host path. The Teenva URL runs on the language-model path.

`ChatModeKind` in `chat/common/constants.ts` is `ask`, `edit`, and `agent`. Agent sessions also carry `interactive`, `plan`, and `autopilot`. Both are upstream workbench concepts. Teenva did not add a mode of its own.

## What the workbench already gives an agent

These capabilities are in the fork because they are in the VS Code chat workbench. They are available when a session uses that workbench, which depends on the session type.

### Local harness tools

Registered in `chat/common/tools/builtinTools/tools.ts` and nearby contributions:

- Edit files (`editFileTool`)
- Ask the user questions
- Review a plan
- Manage a todo list
- Confirmations, including a confirmation over modified files
- Mark a task complete
- Artifacts and artifact rules (behind a setting)
- Run a subagent
- Fetch a web page (native tool)
- External-path confirmation for `copilot_readFile` and `copilot_listDirectory`

Terminal tools (`terminalContrib/chatAgentTools`): run and confirm commands, read output, send input, kill a terminal, read selection, read the last command, and create or run VS Code tasks.

Browser tools (`browserView/.../browserTools.contribution.ts`): open, read, screenshot, navigate, click, drag, hover, type, handle dialogs, list pages, and run Playwright code.

Also present: MCP tool registration, rename, usages, extension search and install, test running, and automations tools.

### Agent Host tool set

`copilotCliBuiltinToolSet.ts` documents the Copilot CLI tools the host expects:

- Shell sessions: `bash` / `powershell`, list, read, stop, write
- Files: `view`, `edit`, `create`, `apply_patch`
- Search: `glob`, `grep`
- Delegation: `task`, `list_agents`, `read_agent`
- `ask_user`, `skill`, `read_resource`, `web_fetch`

The host tree (`src/vs/platform/agentHost`) also contains sandbox policy, worktrees, session history, MCP, computer use, image generation configuration, a local model bridge, Claude and Codex providers, and cloud sandbox sharing. That is a large product surface. It is GitHub’s agent host, vendored into the fork.

### Instructions, skills, and checkpoints

`promptsServiceImpl.ts` discovers prompt files, custom agents, and skills (including the usual skill folders). Checkpoints exist for chat editing (`chatEditingCheckpointTimeline`) and for Agent Host review (`agentHostCheckpointReview`). Inline completions exist as the editor’s ghost-text feature (`inlineCompletions`), which renders a provider. Teenva does not ship its own completion model in the files reviewed.

### Declared limits of the built-in Teenva model

The provider metadata sets `vision: false` and `maxOutputTokens: 16000`. Screenshot tools and image attachments need a vision-capable model. Long agent turns (a multi-file patch plus explanation) hit 16k output quickly. An output-limit cutoff should be a recoverable event: retry with a “be more concise, one step at a time” nudge. The Teenva provider record does not describe that recovery; it only declares the window.

## What is actually missing

The workbench is not an empty shell. The missing pieces are the ones that make an agent reliable on *Teenva’s* model:

1. **A runtime Teenva owns.** Tool choice, retries, compaction, and stop conditions for `teenva-ai` are whatever the workbench chat service does for a generic tool-calling model. There is no Teenva loop with loop detection, mistake limits, or overflow recovery.
2. **One model path.** The branded Agents experience and the Teenva endpoint are different stacks.
3. **Per-model tool instructions.** The prompt and the tool schema should change for the model in use. Teenva sends one chat-completions model id with a fixed window.
4. **A repo index Teenva controls.** Search in this fork is workspace search plus whatever the Copilot host adds. There is no Teenva embedding index, symbol graph, or “what changed recently” memory.
5. **An edit predictor.** Inline completions depend on a provider. A fast next-edit model is separate from chat. Teenva has the UI slot and no model behind it.
6. **Isolated parallel work on the Teenva model.** Worktrees and cloud sandboxes exist for the Agent Host. They are not a Teenva-model fleet.
7. **Evals for the Teenva agent.** This fork’s tests cover the workbench. They do not score “Teenva AI implemented the task.”

## Practical consequence

A user who selects Teenva AI in the model picker gets a generic tool-calling chat model inside a very capable editor. A user who opens the Agents window gets a Copilot-class agent whose brain is still the Copilot SDK. Closing that gap is an architecture job: put a Teenva runtime under both surfaces, then invest in index, edit prediction, and evals.
