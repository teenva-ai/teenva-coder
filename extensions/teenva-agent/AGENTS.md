# Teenva Agent extension

This is the built-in AI extension of Teenva Coder. Users see it as "Teenva AI". It provides the coding agent in the chat panel, the agent runtime for the Agents window, inline chat, grey text completions and next edit suggestions. The default model is `teenva-ai`. Other providers work through bring-your-own-key (BYOK).

## Validating changes

- Run the smallest targeted tests that cover the change: `npx vitest run <path/to/file.spec.ts>`.
- `pnpm run test:unit` runs all unit tests. `pnpm run typecheck`, `pnpm run lint` and `pnpm run compile` cover the whole extension. Use them for broad changes or when build or type configuration changes.
- If the `watch` task is already running, use its diagnostics.
- The "Launch Teenva Agent" debug configuration starts the watchers and opens the local Teenva Coder build with the debugger attached.

## Where to look

Paths below are relative to `src/extension/` unless they start with `src/` or `../`.

- `teenvaAgent/`: Teenva behavior on top of the chat loop.
  - `codingAgentLoopPolicy.ts`: per-turn policies, guards and stop checks.
  - `codingAgentContextPrompt.ts`, `codingAgentModePrompt.ts`: working style, context and mode prompts.
  - `workspaceContext.ts`, `preRetrieval.ts`, `knowledge*.ts`: workspace rules, retrieval and lessons.
  - `teenvaSettings.ts`, `codingAgentGuardSettings.ts`: settings.
  - `teenvaBackend.ts`, `teenvaBackendFlows.ts`: optional backend help. On any failure, fall back silently to local behavior.
  - `extraTools/`: Teenva tools, registered in `register.ts`.
  - `agentHostRuntime.ts`: built as `dist/teenvaAgentRuntime.js` for the Agents window. Nothing it imports may use `vscode`.
- `../../teenva-agent/src/`: the shared headless agent runtime. Put logic that does not need the editor there. Import it by relative path.
- `intents/node/toolCallingLoop.ts`, `intents/node/agentIntent.ts`: the chat agent loop.
- `conversation/`: chat participants. `agents/`: ask, plan and explore agents.
- `prompts/node/`: prompt-tsx prompts. `prompt/`: conversation state, request fetching and summarization.
- `tools/`: language model tools. `mcp/`: MCP integration.
- `byok/`: model providers. `teenva-ai` uses the `customendpoint` provider.
- `inlineChat/`, `inlineChat2/`: inline chat.
- `teenvaSuggestions/`, `src/platform/teenvaSuggestions/`: the model and API key used for code suggestions.
- `completions/`, `completions-core/`: grey text completions.
- `inlineEdits/`, `xtab/`: next edit suggestions.
- `extension/`: activation. Register services in `services.ts` and features in `contributions.ts`.

## Structure

- `src/util/` holds utilities, `src/platform/` shared services and `src/extension/` features. Imports only go down that list.
- Put files in a layer folder: `common`, `vscode`, `node` or `vscode-node`. `common` and `node` must not use `vscode` at runtime.
- Do not import from the repository's root `src/vs/`. Treat `src/util/vs/` as read-only.
- Declare commands, settings and tools in `package.json`, with their text in `package.nls.json`. Settings start with `teenva.agent.`.

## Coding standards

- Use tabs, single quotes for internal strings, arrow functions and curly braces on every `if` and loop.
- Use `PascalCase` for types and `camelCase` for values. Export only what other files need.
- Use proper types and `readonly`. Avoid `any`, `unknown` and casts.
- Prefer services and dependency injection over raw APIs: `IFileSystemService` over `fs`, `ILogService` over `console.log`, `URI` over string paths. Dispose what you register.
- Never log or store API keys in plain text.
- Use Teenva names in new user-visible text and identifiers.

## Tests

- Unit tests are `*.spec.ts` or `*.spec.tsx` files next to the code, usually in a `test/` folder. Keep them deterministic and off the network.
- See `.github/instructions/` for guidelines on unit tests, prompt-tsx and model-specific prompts.
