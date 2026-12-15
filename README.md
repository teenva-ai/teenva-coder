<p align="center">
  <img src="src/vs/workbench/browser/media/teenva-logo.png" alt="Teenva Coder" width="120" />
</p>

<h1 align="center">Teenva Coder</h1>

<p align="center">
  <strong>Open-source AI code editor and coding agent</strong><br />
  A desktop IDE for writing, reviewing, and changing software with the model you choose.
</p>

<p align="center">
  <a href="https://coder.teenvaai.in/">Website</a> ·
  <a href="https://coder.teenvaai.in/downloads">Downloads</a> ·
  <a href="https://coder.teenvaai.in/docs">Documentation</a> ·
  <a href="https://coder.teenvaai.in/support">Support</a> ·
  <a href="https://teenvaai.com/">Company</a>
</p>

<p align="center">
  <a href="LICENSE.txt"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-0B0B0B?style=flat-square" /></a>
  <a href="https://coder.teenvaai.in/downloads"><img alt="Platforms: macOS · Windows · Linux" src="https://img.shields.io/badge/Platforms-macOS%20%7C%20Windows%20%7C%20Linux-111111?style=flat-square" /></a>
  <a href="https://teenvaai.com/"><img alt="Teenva AI" src="https://img.shields.io/badge/By-Teenva%20AI-111111?style=flat-square" /></a>
</p>

---

## Overview

**Teenva Coder** is an open-source AI-powered code editor maintained by [Teenva AI and Digital Ventures Private Limited](https://teenvaai.com/). It combines a full desktop development environment with an integrated coding agent, chat, and inline completions.

You can use the built-in **Teenva AI** model or connect OpenAI-compatible and custom endpoints. API keys are stored in the operating system credential store.

| Capability | Description |
| --- | --- |
| Coding agent | Multi-step agent that can read, search, edit, and run tools under your permissions |
| Modes | Ask, Plan, Agent, Autopilot, and Debug |
| Models | Teenva AI plus bring-your-own-model (BYOM) endpoints |
| IDE | Explorer, search, Git, terminal, debugger, extensions, and language services |
| Platforms | macOS, Windows, and Linux |
| License | MIT |

**Product:** [coder.teenvaai.in](https://coder.teenvaai.in/) · **Company:** [teenvaai.com](https://teenvaai.com/) · **Project lead:** [Abhiraj Anand](https://www.linkedin.com/in/sabhirajanand/)

---

## Links

| Resource | URL |
| --- | --- |
| Website | [https://coder.teenvaai.in/](https://coder.teenvaai.in/) |
| Downloads | [https://coder.teenvaai.in/downloads](https://coder.teenvaai.in/downloads) |
| Documentation | [https://coder.teenvaai.in/docs](https://coder.teenvaai.in/docs) |
| Getting started | [https://coder.teenvaai.in/docs/getting-started](https://coder.teenvaai.in/docs/getting-started) |
| Support | [https://coder.teenvaai.in/support](https://coder.teenvaai.in/support) |
| Privacy | [https://coder.teenvaai.in/privacy](https://coder.teenvaai.in/privacy) |
| Terms | [https://coder.teenvaai.in/terms](https://coder.teenvaai.in/terms) |
| License (web) | [https://coder.teenvaai.in/license](https://coder.teenvaai.in/license) |
| Company | [https://teenvaai.com/](https://teenvaai.com/) |

---

## Features

### Coding agent

- Agent loop with tools for reading, searching, editing, and running terminal commands
- Modes: **Ask** (read-only), **Plan** (propose a plan and wait), **Agent** (edit and use tools), **Autopilot**, and **Debug**
- Permissions and approvals for sensitive actions; Plan mode blocks mutating shell commands until you approve
- Shared runtime with the headless `teenva` CLI for use inside or outside the editor

### Models

- Built-in Teenva AI over an OpenAI-compatible chat-completions API
- Support for additional providers and custom endpoints
- Setup prompted when a required key or setting is missing
- Secrets stored through the OS credential manager

### Desktop IDE

- Workbench with explorer, search, source control, terminal, debugger, and extensions
- Language intelligence: hover, go to definition, rename, diagnostics, and completions
- MCP server support, with allowlists for scheduled runs
- Teenva Dark and Teenva Light themes
- Product identity: `teenvacoder`, data folder `.teenvacoder`, protocol `teenvacoder://`

### Workspace controls

- Workspace Trust, checkpoints before the first edit, project rules, and hooks
- Lexical search with optional hashed semantic ranking
- Tab completions separate from the agent loop
- Agents window for session progress and approvals

---

## Install

### Download

1. Go to [coder.teenvaai.in/downloads](https://coder.teenvaai.in/downloads)
2. Install the build for macOS, Windows, or Linux
3. Follow [Getting started](https://coder.teenvaai.in/docs/getting-started)

### Build from source

**Requirements:** Node.js 24, pnpm 12.26.0 or newer, Git LFS, and a C++ toolchain (Xcode Command Line Tools on macOS).

```bash
git clone <repository-url>
cd Teenva-Coder
pnpm install
pnpm run compile-client
./scripts/code.sh
```

```bash
pnpm run typecheck-client
```

```bash
cd teenva-agent
npm test
```

```bash
cd teenva-agent
npm run teenva -- run --message "Say hello" --root .
```

---

## Architecture

```text
Teenva Coder (desktop IDE)
        │
        ▼
Editor adapter (extensions/.../teenvaAgent)
        │  files · diagnostics · hooks · index · checkpoints
        ▼
teenva-agent (loop · tools · modes · compaction)
        │
        ▼
Chat-completions API → https://ai-api.teenvaai.in/api/v1/chat/completions
```

The `teenva` CLI uses `teenva-agent` directly without the desktop shell.

---

## Modes

| Mode | Behavior |
| --- | --- |
| **Ask** | Read, search, and answer. No edits. |
| **Plan** | Read, search, and present a plan. Waits for approval. |
| **Agent** | Edit files, run commands, and use enabled tools. |
| **Debug** | Investigate from a hypothesis; remove `TEENVA_DEBUG` markers before finish. |

Plan mode does not self-approve in the same turn. Mutating shell commands remain blocked until the plan is approved.

---

## Agent tools

| Tools | Purpose |
| --- | --- |
| `read_files`, `search` | Inspect the workspace |
| `edit`, `delete_file` | Apply precise edits (`delete_file` always requires approval) |
| `run_terminal` | Run a single program |
| `ask_user`, `todo_write`, `finish` | Questions, checklists, and clean completion |
| `load_skill`, `task`, `best_of_n` | Skills, subagents, and parallel attempts |
| `git_status`, `diff_stat`, `create_pull_request` | Git and pull-request helpers (PR creation requires approval) |

Repeated identical tool calls stop the run. Transient provider errors retry with backoff. Large tool output is cached. History is compacted when the context window would overflow.

---

## Repository layout

| Path | Description |
| --- | --- |
| `src/` | Desktop editor (workbench, chat, Agents window) |
| `extensions/` | Built-in extensions, including the Teenva agent host |
| `teenva-agent/` | Agent runtime and `teenva` CLI |
| `docs/` | Product and agent documentation |
| `product.json` | Product name, protocol, bundle identifiers, and public URLs |
| `LICENSE.txt`, `NOTICE`, `ThirdPartyNotices.txt` | License and attribution |

---

## FAQ

**What is Teenva Coder?**  
An open-source AI code editor with an integrated coding agent and bring-your-own-model support, from Teenva AI and Digital Ventures Private Limited.

**Is it free and open source?**  
Yes. It is released under the MIT License. Microsoft’s copyright (upstream editor) and Teenva’s copyright are both listed in [LICENSE.txt](LICENSE.txt). Both notices must be retained when redistributing.

**Which models are supported?**  
Teenva AI is included. Additional OpenAI-compatible and custom endpoints can be configured. Keys are stored in the OS credential store.

**Can the agent run outside the editor?**  
Yes. The `teenva-agent` package powers both the editor and the headless `teenva` CLI.

**Where are installers and documentation?**  
[Downloads](https://coder.teenvaai.in/downloads) · [Documentation](https://coder.teenvaai.in/docs) · [Support](https://coder.teenvaai.in/support)

**Is Teenva Coder affiliated with Microsoft?**  
No. Teenva Coder is an independent product and is not affiliated with, endorsed by, or sponsored by Microsoft. Visual Studio, Visual Studio Code, and VS Code are trademarks of Microsoft Corporation. This project builds on MIT-licensed Code - OSS with Teenva’s product layer.

---

## License and attribution

| Role | Party |
| --- | --- |
| Upstream editor (Code - OSS) | Microsoft Corporation — Copyright (c) 2015–present |
| Teenva Coder product and agent | [Teenva AI and Digital Ventures Private Limited](https://teenvaai.com/) — Copyright (c) 2026 |
| Project lead | [Abhiraj Anand](https://www.linkedin.com/in/sabhirajanand/) |

- License: [MIT](LICENSE.txt)
- Privacy: [coder.teenvaai.in/privacy](https://coder.teenvaai.in/privacy)
- Terms: [coder.teenvaai.in/terms](https://coder.teenvaai.in/terms)
- License page: [coder.teenvaai.in/license](https://coder.teenvaai.in/license)

Before redistributing a build, read [NOTICE](NOTICE). Retain Microsoft copyright headers on files this fork did not rewrite. See [ThirdPartyNotices.txt](ThirdPartyNotices.txt) for bundled third-party notices.

---

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). File Teenva Coder issues on this repository.

---

<p align="center">
  <a href="https://coder.teenvaai.in/">coder.teenvaai.in</a>
  ·
  <a href="https://teenvaai.com/">teenvaai.com</a>
  ·
  <a href="https://www.linkedin.com/in/sabhirajanand/">Abhiraj Anand</a>
</p>
