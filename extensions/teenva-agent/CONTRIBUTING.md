# Contributing to the Teenva Agent extension

The Teenva Agent extension is the built-in AI extension of Teenva Coder, shown to users as "Teenva AI". It lives in `extensions/teenva-agent` and is built and shipped together with the editor.

* [Reporting issues](#reporting-issues)
* [Requirements](#requirements)
* [First-time setup](#first-time-setup)
* [Building and running](#building-and-running)
* [Testing](#testing)
* [Code structure](#code-structure)
* [Agent mode](#agent-mode)
* [Tools](#tools)
* [Developing prompts](#developing-prompts)
* [Troubleshooting](#troubleshooting)
* [API updates](#api-updates)

## Reporting issues

Before you open a new issue, search the existing issues in the Teenva Coder repository to see whether the bug or feature request has already been filed. If it has, add any relevant details there.

File one issue per problem. Many issues look similar but have different causes, so only comment on an existing issue when it describes the same problem. Include:

* The version of Teenva Coder and your operating system
* The model and provider you used, if relevant
* Steps that reproduce the issue
* What you expected and what actually happened
* A code snippet or prompt that demonstrates the issue, or a link to a repository that reproduces it. Share code as text so developers can copy it.
* Screenshots or a recording, if they help
* Errors from the Developer Tools console (Help > Toggle Developer Tools)

Remove API keys and other secrets from anything you share.

## Requirements

* Node.js 24 (see `.nvmrc` at the repository root)
* pnpm 12.26.0 or newer
* A C++ toolchain for native modules (Xcode Command Line Tools on macOS, Visual Studio Build Tools on Windows)

## First-time setup

1. From the repository root, install dependencies and build the editor and the extension:

   ```bash
   pnpm install
   pnpm run compile
   ```

2. Open the `extensions/teenva-agent` folder in your editor. The launch configurations and tasks described below are defined in its `.vscode` folder.
3. Install the recommended extensions listed in `.vscode/extensions.json`. They provide linting, formatting, esbuild problem matchers and test integration.
4. Start the **Launch Teenva Agent** debug configuration. It starts the `watch` task and opens the local Teenva Coder build with the debugger attached.
5. In that window, run **Teenva AI: Set Up Model** from the Command Palette and add a Teenva AI API key.

Unless noted otherwise, run the commands in this guide from `extensions/teenva-agent`.

## Building and running

### Scripts

| Command | What it does |
| --- | --- |
| `pnpm run compile` | Builds the extension for development into `dist/` |
| `pnpm run build` | Builds a minified extension with external sourcemaps |
| `pnpm run watch` | Rebuilds and typechecks on every change |
| `pnpm run typecheck` | Typechecks the extension |
| `pnpm run lint` | Lints the extension with oxlint |
| `pnpm run tsfmt` | Verifies TypeScript formatting |
| `pnpm run prettier` | Formats files with Prettier |

### Tasks

Run these with **Tasks: Run Task** from the Command Palette.

| Task | What it does |
| --- | --- |
| `watch` | Default build task (`Cmd+Shift+B` or `Ctrl+Shift+B`). Installs dependencies if `node_modules` is missing, then starts the esbuild and typecheck watchers. It also starts when the folder opens. |
| `compile` | Runs `pnpm run compile` |
| `Typecheck` | Runs `pnpm run typecheck` |
| `Compile & Launch Teenva Coder` | Compiles the extension and starts the local Teenva Coder build |
| `Install dependencies` | Runs `pnpm install --frozen-lockfile` |
| `Unit tests` | Default test task. Runs `pnpm run test:unit` |

If you have the repository root open, use the `Teenva Agent - Build` task to start the extension watcher and `Kill Teenva Agent - Build` to stop it.

### Debug configurations

| Configuration | What it does |
| --- | --- |
| Launch Teenva Agent | Starts the `watch` task and launches Teenva Coder with the debugger attached to the extension host |
| Launch Teenva Agent in Agents Window | Starts the `watch` task and launches the Agents window with the debugger attached to the agent host |
| Attach to Extension Host | Attaches to the extension host of a running development build (port 5870) |
| Attach to Agent Host | Attaches to the agent host of a running development build (port 5878) |
| Debug Unit Tests | Runs the unit tests under the debugger |
| Extension Tests | Runs the extension integration tests |
| Launch Teenva Agent with TypeScript Server Debugging | Launches Teenva Coder with debugging enabled for the TypeScript server |
| Attach to TypeScript Server | Attaches to that TypeScript server (port 9223) |

To launch without a debugger, run `../../scripts/code.sh` (`..\..\scripts\code.bat` on Windows). To drive a running build from an agent, see the [launch skill](.agents/skills/launch/SKILL.md).

## Testing

### Unit tests

Unit tests run in Node.js with Vitest. They are `*.spec.ts` or `*.spec.tsx` files next to the code, usually in a `test/` folder. Keep them deterministic and off the network.

```bash
npx vitest run <path/to/file.spec.ts>   # one file
pnpm run vitest                         # watch mode
pnpm run test:unit                      # all unit tests
pnpm run bench                          # benchmarks
```

See the [unit test guidelines](.github/instructions/vitest-unit-tests.instructions.md) for more.

### Integration tests

Integration tests run inside the editor and use the bundle in `dist/test-extension.js`, so compile the extension first. To run them against the local Teenva Coder build, run this from the repository root:

```bash
pnpm run test-extension -l teenva-agent
```

From the extension folder, `pnpm run test:extension` runs the same tests. Set `VSCODE_UNDER_TEST` to the path of a Teenva Coder executable to choose which build it uses.

### Before you submit a change

Run the smallest set of tests that covers your change. For broad changes, or changes to build or type configuration, run `pnpm run typecheck`, `pnpm run lint`, `pnpm run test:unit` and `pnpm run compile`. If the `watch` task is running, check its diagnostics.

## Code structure

[AGENTS.md](AGENTS.md) maps each feature to its folder and lists the coding standards. Read it before making changes.

### Layers

A layer is a runtime target defined by the APIs available to it. Source files live in a folder named after their layer.

* `common`: JavaScript and its built-in APIs. Types from the `vscode` API are allowed, but runtime access is not.
* `vscode`: Runtime access to the `vscode` API. Can use `common`.
* `node`: Node.js APIs and modules. Can use `common` and `node`.
* `vscode-node`: `vscode` and Node.js APIs. Can use `common`, `vscode` and `node`.
* `worker`: Web Worker APIs. Can use `common`.
* `vscode-worker`: `vscode` and Web Worker APIs. Can use `common`, `vscode` and `worker`.

The top-level folders in `src/` group code by responsibility:

* `src/util`: Utilities used everywhere. Tests that run outside the editor can load them. They cannot import from `src/platform` or `src/extension`.
* `src/platform`: Shared services such as configuration and search. Can import from `src/util`.
* `src/extension`: Feature code. Can import from `src/util` and `src/platform`.

Put agent logic that does not need the editor in the shared runtime at [`../../teenva-agent/src/`](../../teenva-agent/src/) and import it by relative path.

### Runtimes

* `src/extension/extension/vscode-node/extension.ts` is the entry point for the desktop extension host. It is built as `dist/extension.js`.
* `src/extension/teenvaAgent/agentHostRuntime.ts` is the entry point for the Agents window. It is built as `dist/teenvaAgentRuntime.js` and loaded by the agent host process, so nothing it imports may use `vscode`.
* `src/extension/extension/vscode-worker/extension.ts` is the entry point for the web worker extension host. It is built as `dist/web.js`.

Keep runtime-specific code to a minimum. Code meant for the web worker cannot use Node.js APIs such as `fs` or `process.env`, Node.js modules without a web build, or extensions that are unavailable on the web.

### Contributions and services

The extension is built from contributions and services, so components stay isolated and still share functionality.

Contributions are registered here and picked up when the extension starts:

* `src/extension/extension/vscode/contributions.ts`: both extension hosts
* `src/extension/extension/vscode-node/contributions.ts`: Node.js extension host only
* `src/extension/extension/vscode-worker/contributions.ts`: web worker extension host only

Services are registered with the instantiation service that creates those contributions:

* `src/extension/extension/vscode/services.ts`: both extension hosts
* `src/extension/extension/vscode-node/services.ts`: Node.js extension host only
* `src/extension/extension/vscode-worker/services.ts`: web worker extension host only

Prefer the `vscode` layer when a service or contribution can work in every runtime.

### Shared editor utilities

The extension reuses utilities from the editor's `src/vs/base/common`, such as `async.ts` and `strings.ts`, through copies in `src/util/vs`. Do not import from the repository's root `src/vs/` directly.

To add a module, add it to the list at the end of `script/setup/copySources.ts` and run `pnpm exec tsx script/setup/copySources.ts`. The script regenerates the whole `src/util/vs` folder, so review the result. Treat `src/util/vs` as read-only and make changes in the original source.

### Tree Sitter

Tree Sitter grammars come as prebuilt WASM from [`@vscode/tree-sitter-wasm`](https://github.com/microsoft/vscode-tree-sitter-wasm). `script/postinstall.ts` lists the grammars that are copied to `dist/`.

## Agent mode

The main files for the coding agent in the chat panel are:

* [`chatParticipants.ts`](src/extension/conversation/vscode-node/chatParticipants.ts): Registers agent mode and the other chat participants, and handles requests from the editor.
* [`agentIntent.ts`](src/extension/intents/node/agentIntent.ts): Prepares each agent request, including its tools and prompt.
* [`toolCallingLoop.ts`](src/extension/intents/node/toolCallingLoop.ts): Runs the agent loop.
* [`agentPrompt.tsx`](src/extension/prompts/node/agent/agentPrompt.tsx): Entry point for rendering the agent prompt.
* [`defaultAgentInstructions.tsx`](src/extension/prompts/node/agent/defaultAgentInstructions.tsx) and [`teenvaPrompts.tsx`](src/extension/prompts/node/agent/teenvaPrompts.tsx): Default and Teenva-specific agent instructions.
* [`codingAgentLoopPolicy.ts`](src/extension/teenvaAgent/codingAgentLoopPolicy.ts): Teenva policies, guards and stop checks for each turn.
* [`codingAgentContextPrompt.ts`](src/extension/teenvaAgent/codingAgentContextPrompt.ts) and [`codingAgentModePrompt.ts`](src/extension/teenvaAgent/codingAgentModePrompt.ts): Working style, context and mode prompts.

Agent mode is a chat participant marked as the default for the `agent` mode in `package.json`. It invokes tools through `vscode.lm.invokeTool` and uses some proposed API.

The Agents window uses a separate path. The Teenva provider in `src/vs/platform/agentHost/node/teenva/` at the repository root loads [`agentHostRuntime.ts`](src/extension/teenvaAgent/agentHostRuntime.ts).

## Tools

The extension registers its own tools, and more tools come from other extensions and MCP servers. The tool picker decides which tools are enabled, and that set reaches the agent on the `ChatRequest`. Some edit tools are only enabled for certain models or configurations. The agent makes the final choice in [`agentIntent.ts`](src/extension/intents/node/agentIntent.ts), and [`codingAgentToolTrim.ts`](src/extension/teenvaAgent/codingAgentToolTrim.ts) leaves out tools a request cannot use.

### Developing tools

Tools are registered through the Language Model Tool API. The key parts are:

* [`package.json`](package.json): Tool descriptions and schemas, with user-facing text in `package.nls.json`.
* [`toolNames.ts`](src/extension/tools/common/toolNames.ts): Tool names.
* [`tools/node/`](src/extension/tools/node/): Tool implementations. Most implement `vscode.LanguageModelTool`. Tools that need extra behavior implement the extended interface in [`toolsRegistry.ts`](src/extension/tools/common/toolsRegistry.ts).
* [`teenvaAgent/extraTools/`](src/extension/teenvaAgent/extraTools/): Teenva tools, registered in `register.ts`.

Read [tools.md](docs/tools.md) before adding a new tool.

## Developing prompts

Prompts are composed with [prompt-tsx](https://github.com/microsoft/vscode-prompt-tsx), a TSX-based framework.

### Why TSX prompts

* **Token budgets.** A prompt is a tree of components. Each node has a `priority`, where a higher number means higher priority. When a prompt exceeds the token budget, the renderer prunes the lowest-priority content and keeps the rest in its declared order.
* **Reuse with control.** Each feature owns the system, user and assistant messages it sends to the model, and can still reuse shared elements such as safety rules.

### Quickstart

Define a prompt component that extends `PromptElement` and returns chat messages from `render`:

```tsx
interface CatPromptProps extends BasePromptElementProps {
	readonly query: string;
}

export class CatPrompt extends PromptElement<CatPromptProps> {
	render() {
		return (
			<>
				<SystemMessage priority={1000}>
					Respond to all messages as if you were a cat.
				</SystemMessage>
				<UserMessage priority={900}>
					{this.props.query}
				</UserMessage>
			</>
		);
	}
}
```

Render it with `PromptRenderer` from [`promptRenderer.ts`](src/extension/prompts/node/base/promptRenderer.ts). The result contains the messages to send to the model:

```ts
const renderer = PromptRenderer.create(this.instantiationService, this.endpoint, CatPrompt, { query });
const { messages } = await renderer.render(progress, token);
```

Prompt elements can return other prompt elements. Common building blocks:

* `SystemMessage`, `UserMessage` and `AssistantMessage` produce the matching message roles.
* `SafetyRules` is usually included in a `SystemMessage`.

Do asynchronous work, such as editor API calls or extra model requests, in an `async render` method. Some older components use a `prepare` method instead.

JSX does not preserve newlines in text. Use `<br />` wherever you need a line break.

For more guidance, see the [prompt-tsx guidelines](.github/instructions/prompt-tsx.instructions.md) and the [model-specific prompt guidelines](.github/instructions/model-prompts.instructions.md).

## Troubleshooting

### Reading requests

Run **Developer: Show Chat Debug View** from the Command Palette to inspect the requests made by Teenva AI. Each entry shows the prompt sent to the model, the enabled tools, the response and other details. Check the prompt whenever you change it. To save a request log, right-click an entry and choose **Export as...**.

The view also lists tool calls on their own and offers a prompt-tsx debug view.

This log helps when investigating agent behavior, but it can contain file contents, terminal output and other personal information. Review it carefully before sharing it.

## API updates

The extension and the editor are developed in the same repository and ship together. When you change an extension API that the extension uses, update the extension in the same change. This includes renaming a method, changing parameters, adding a response type to `ChatResponseStream` and adding a new API proposal.

Proposed APIs are declared in `src/vscode-dts/` at the repository root. To use one, add its name to `enabledApiProposals` in `package.json`.
