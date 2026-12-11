# Teenva Coder — Open-Source AI Code Editor

Teenva Coder is an open-source AI code editor for writing, reviewing, and changing software with a model you choose. [Teenva AI and Digital Ventures Private Limited](https://teenvaai.com/) maintains this fork of [Code - OSS](https://github.com/microsoft/vscode), the MIT-licensed source of Visual Studio Code. Abhiraj Anand leads the project.

The editor keeps the Code - OSS workbench: files, language servers, terminal, debugger, Git, and extensions. Teenva adds a product identity, a bring-your-own-model chat, inline completions, and a coding agent whose loop can also run outside the editor.

Website: [https://teenvaai.com/](https://teenvaai.com/)
Project lead: [Abhiraj Anand](https://www.linkedin.com/in/sabhirajanand/)
License: [MIT](LICENSE.txt)

## What Teenva Coder is

Teenva Coder is a desktop code editor and AI coding tool. It is built from Code - OSS and released under the same MIT license, with Microsoft’s copyright kept beside Teenva’s copyright. The name on the window, the dock icon, the data folder, and the URL protocol are Teenva Coder (`teenvacoder`, `.teenvacoder`, `teenvacoder://`).

People looking for an open-source AI code editor, a VS Code fork, a Code - OSS distribution with a coding agent, or a bring-your-own-model IDE can build this repository and run it locally. Packaged installers are not published from this tree yet. The supported way to run Teenva Coder today is to compile it from source.

## Who builds Teenva Coder

| Role | Who |
| --- | --- |
| Original Code - OSS | [Microsoft Corporation](https://github.com/microsoft/vscode), Copyright (c) 2015 - present |
| Fork and Teenva product | [Teenva AI and Digital Ventures Private Limited](https://teenvaai.com/), Copyright (c) 2026 |
| Project lead | [Abhiraj Anand](https://www.linkedin.com/in/sabhirajanand/) |

Microsoft wrote Code - OSS. Teenva AI and Digital Ventures Private Limited maintains this fork and the Teenva agent. Abhiraj Anand leads that work. Bundled third-party copyrights stay in [ThirdPartyNotices.txt](ThirdPartyNotices.txt).

Teenva Coder is an independent product. It is not affiliated with, endorsed by, or sponsored by Microsoft. Visual Studio, Visual Studio Code, and VS Code are trademarks of Microsoft Corporation.

## Major upgrades in this fork

These are the product changes Teenva made on top of Code - OSS.

### Teenva product identity

The application identifies itself as Teenva Coder. `product.json` sets the short name, the long name “Teenva Coder - AI-Powered Coding Tool”, the application name `teenvacoder`, the user data folder `.teenvacoder`, the shared data folder `.teenvacoder-shared`, the protocol `teenvacoder`, the Windows AppUserModelId `Teenva.Coder`, and the macOS bundle id `com.teenva.coder`.

The dock icon, title bar, banner, walkthrough, update tooltip, and welcome tab use the Teenva logo.

### Welcome screen and first-run onboarding

The welcome page opens with the Teenva logo and the line “An AI coding tool that runs on your models.” First-run onboarding offers two actions: “Set up Teenva AI” and “Start coding.” Setup runs the command `teenva.ai.setup`. The default onboarding view is that choice. It does not start with a GitHub, Google, Apple, or Microsoft sign-in form.

### Teenva Dark and Teenva Light

The default color themes are labeled Teenva Dark and Teenva Light. Their internal ids stay `Dark 2026` and `Light 2026`, so existing theme settings still resolve. Dark chrome uses an ink palette: near-black canvas, a slightly lifted editor surface, and light text. Light chrome uses warm paper and black controls. On macOS the editor font defaults to SF Mono at 13px. High-contrast themes are left as they shipped in Code - OSS.

### Bring your own model

Teenva AI is a built-in language model in the chat model picker. It uses the OpenAI-compatible chat-completions API at `https://ai-api.teenvaai.in/api/v1/chat/completions`. The vendor id is `customendpoint`, the group name is `Teenva AI`, and the model id is `teenva-ai`. Tool calling is enabled. The recorded window is 128,000 input tokens and 16,000 output tokens. Vision is off on that default model, so image reads return a short refusal and do not attach image bytes.

Any other model that is missing a required setting or a secret opens a setup form before the message is sent. Cancel leaves the draft in the input. API keys are stored through the editor’s language-model secret store, which uses the operating system credential manager. Keys are not written into settings files.

### Chat for Ask, Plan, Agent, and Debug

Chat is the workbench chat panel: streaming markdown, code blocks, history, and an input box. Teenva hides the getting-started tip above the transcript and hides the signed-out card that offered “Add Models” and “Sign In.”

The Teenva runtime has four modes:

| Mode | What the model may do |
| --- | --- |
| Ask | Read, search, and answer |
| Plan | Read, search, and present a plan, then wait |
| Agent | Edit files, run commands, and use the enabled tools |
| Debug | Work from a hypothesis, and remove every `TEENVA_DEBUG` marker before it finishes |

Plan mode stops after the plan. The model cannot approve its own plan in the same turn. A command guard blocks mutating shell commands in plan mode before they run. Approval of the plan arrives as a user message.

### Coding agent

The agent loop is the [`teenva-agent`](teenva-agent) package. It does not import the editor API, so the same loop runs in the chat panel and in a headless CLI. The editor adapter lives in `extensions/copilot/src/extension/teenvaAgent/`. When the selected model is Teenva AI, chat calls this runtime. Other models keep the host’s own chat participant.

The model sees a short tool list with the rules written on each tool:

- `read_files` reads up to 10 files, with line ranges, and caps each result at 400 lines.
- `search` searches the workspace. Lexical search is the default. A question can use hashed semantic ranking when the local index is trusted.
- `edit` replaces an exact string and fails unless that string matches once.
- `delete_file` deletes one file and always asks for approval.
- `run_terminal` runs one program. It is not the way to read or search files.
- `ask_user` asks a structured question. The model does not invent the answer.
- `todo_write` keeps a checklist for the session.
- `load_skill` loads a skill by name. A user-invoked skill runs only after the user types its slash command.
- `finish` ends the run. It is refused while diagnostics are dirty, while a goal check fails, or while a file the model claimed to write is missing.
- `task`, `resume_task`, and `interrupt_task` start, continue, and stop a child agent. The child does not see the parent transcript.
- `best_of_n` runs two or three attempts, each in its own worktree, when the host can create one.
- `remember` appends one fact to `.teenva/memories.md`, capped at 200 lines.

GitHub status, a capped diff stat, failing checks, and pull request creation are tools: `git_status`, `diff_stat`, `failing_checks`, and `create_pull_request`. Creating a pull request requires approval and does not push.

`explore` is a read-only child limited to 8 turns. `review` returns a findings table of severity, location, and finding. A steered note typed while the agent is working is delivered at the next tool boundary. `/shell` runs the rest of the user’s message as the command text.

Identical repeated tool calls stop the run. Transient provider errors retry with backoff. An output-token cutoff retries with a shorter-step nudge, then stops. Tool output longer than 8 KB is cached. The transcript keeps a preview, and `read_cached_output` returns the rest. When the prompt would overflow the window, the runtime compacts history without calling the model for the summary. The stable system prompt stays at the front. Workspace facts come after it, so a provider can cache the prefix.

### Workspace context, rules, and hooks

Before a turn, the editor can pass a repository map, rules, and skills. Rules are read from `AGENTS.md`, `~/.teenva/rules.md`, and `.teenva/rules`. Hooks are scripts under `.teenva/hooks` and `.teenva/hooks.json`. A hook may allow a call, block it, or inject context. Events include session start and stop, tool call and result, file read and edit, subagent start and stop, prompt submit, compaction, and Tab.

`/goal` arms a checklist. `finish` cannot clear that goal until every check matches the workspace. A written summary is not treated as completion.

Checkpoints are taken before the first edit. Restore puts the files back and leaves the transcript in place, so the user can ask for a different approach without losing the explanation.

### Search and inline completions

Workspace search is ripgrep-style lexical search unless the query is a question and the index embedder is `teenva-hash-v1` with a vector on every chunk. The editor writes `.teenva/search-index.json`, refreshes a file on save, and keeps at most 40 source files. The vectors are a local hash of identifier terms. On the fixed “where is” fixture in this repo, hashed search ranks the right file first on 8 of 8 questions, and a literal search of the question text ranks it first on 0 of 8.

Tab is a separate short completion on the ghost-text UI. It sends the prefix, the suffix, and edits from the last minute. It does not enter the agent loop and it does not send tools. Accepting or dismissing a suggestion can run `beforeTabFileRead` and `afterTabFileEdit` hooks.

### Command-line agent

From `teenva-agent`, the `teenva` command calls the same runtime with no editor:

```bash
npm run teenva -- run --message "Say hello" --root .
```

`teenva schedule` refuses to start when a requested MCP server is missing from the environment allowlist. `teenva cloud` requires a review URL and drops secret-shaped environment keys from the worker environment. A cloud virtual machine that streams into the Agents window is still a later step. The command checks the review link and the environment. It does not provision a machine.

### Agents window

`src/vs/sessions` is the Agents window. It is the session surface for agent work, approvals, and progress, inside the same desktop app.

### Language intelligence and MCP

Hover, go to definition, references, rename, code actions, diagnostics, signature help, and completions stay on the Code - OSS language client and the built-in language extensions. Teenva did not add a second language-server stack.

MCP server discovery, configuration, and tool calls stay on the workbench MCP support. The Teenva scheduler adds an allowlist so a scheduled run cannot call an MCP server that was not named in advance.

## How the pieces fit together

```text
Teenva Coder desktop app          Code - OSS workbench, Teenva brand, chat, Tab
        |
        |  Teenva AI selected
        v
extensions/copilot/.../teenvaAgent     files, diagnostics, hooks, index, checkpoints
        |
        v
teenva-agent                           model loop, tools, modes, compaction
        |
        v
chat-completions endpoint              https://ai-api.teenvaai.in/api/v1/chat/completions
```

The headless `teenva` CLI calls `teenva-agent` directly and skips the desktop app.

## Frequently asked questions

### What is Teenva Coder?

Teenva Coder is an open-source AI code editor from Teenva AI and Digital Ventures Private Limited. It is a fork of Microsoft’s Code - OSS with Teenva branding, bring-your-own-model chat, inline completions, and a coding agent. Abhiraj Anand is the project lead.

### Is Teenva Coder free and open source?

Yes. The source is MIT licensed. Microsoft’s copyright and Teenva’s copyright both appear in [LICENSE.txt](LICENSE.txt). You may use, modify, and redistribute the software under those terms, and you must keep both copyright notices and the license text with substantial copies.

### Which model does Teenva Coder use?

The built-in model is Teenva AI, id `teenva-ai`, served from `https://ai-api.teenvaai.in/api/v1/chat/completions`. You can configure other models. A model with a missing key or a missing required field asks for that configuration before it sends the chat.

### Does the coding agent run inside the editor only?

The editor hosts the agent when Teenva AI is the selected model. The same package, `teenva-agent`, also runs from the `teenva` command with no editor installed in the process. The package does not import the editor API.

### Where are API keys stored?

In the operating system credential store, through the editor’s language-model secret API. The project does not put API keys in source files or in ordinary settings JSON.

### What operating systems can build it?

The upstream editor targets Windows, macOS, and Linux. This fork’s development loop has been exercised on macOS. Node.js 24 and pnpm 12.26.0 or newer are required. A C++ toolchain is required for native modules. Git LFS is required for large files in the tree.

### Where should bugs be reported?

Report Teenva Coder issues on this repository after it is public. The Microsoft VS Code issue tracker is for the upstream project, not for Teenva’s fork.

## Build from source

Requirements:

- Node.js 24
- pnpm 12.26.0 or newer
- Git LFS
- A C++ toolchain (Xcode command line tools on macOS, or the equivalent on Windows or Linux)

```bash
git clone <your-public-repository-url>
cd Teenva-Coder
pnpm install
pnpm run compile-client
./scripts/code.sh
```

Typecheck the client:

```bash
pnpm run typecheck-client
```

Run the agent tests:

```bash
cd teenva-agent
npm test
```

## Repository layout

| Path | What it is |
| --- | --- |
| `src/` | Editor source, forked from Code - OSS |
| `extensions/` | Built-in extensions, including the Teenva agent host |
| `teenva-agent/` | Headless agent runtime and `teenva` CLI |
| `docs/` | Product plan and agent notes, including `docs/TEENVACODER_BUILD_PLAN.md` |
| `product.json` | Teenva Coder names, protocol, bundle ids, and license link |
| `LICENSE.txt` | MIT license with Microsoft and Teenva copyright notices |
| `NOTICE` | Attribution required when you redistribute the software |
| `ThirdPartyNotices.txt` | Copyright notices for bundled third-party code |

## License

[MIT License](LICENSE.txt).

Every copy and every substantial portion of the software must include:

- Copyright (c) 2015 - present Microsoft Corporation
- Copyright (c) 2026 Teenva AI and Digital Ventures Private Limited
- The MIT permission text in [LICENSE.txt](LICENSE.txt)

Read [NOTICE](NOTICE) before you redistribute a build. Leave Microsoft copyright headers on files this fork did not rewrite.

## Contributing

Issues and pull requests are welcome on this repository. [CONTRIBUTING.md](CONTRIBUTING.md) describes the editor workflow inherited from Code - OSS. Send Teenva Coder issues here.

Project lead: [Abhiraj Anand](https://www.linkedin.com/in/sabhirajanand/). Repository access is granted from the GitHub organization that publishes this project.

## Company

Teenva Coder is a product of Teenva AI and Digital Ventures Private Limited.

- Website: [https://teenvaai.com/](https://teenvaai.com/)
- Project lead: [Abhiraj Anand on LinkedIn](https://www.linkedin.com/in/sabhirajanand/)
