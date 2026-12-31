---
name: init
description: Generate or update the project instructions for coding agents
argument-hint: Optional focus area, or a description of a new project
disable-model-invocation: true
---

Create or update the project instructions for coding agents. An argument sets the focus or describes a new project. Do not start the work it describes. Change only instruction files.

1. Look for `AGENTS.md`, `CLAUDE.md`, `.github/copilot-instructions.md`, `.cursorrules`, `.teenva/rules/`, `.cursor/rules/`, `README.md`, `CONTRIBUTING.md` and `docs/`. Update the main instruction file if there is one. Otherwise create `AGENTS.md` in the root.
2. Explore until you know the points below. In a large repository, use `runSubagent` for independent parts of this exploration, and ask each one for findings with paths and what was not checked.
   - Build, test and lint commands, taken from the project's own files
   - Main parts and their boundaries
   - Conventions that differ from common practice
   - Common pitfalls
   - Files that show the usual pattern
3. Write only what an agent cannot easily find by itself. Link to existing docs instead of copying them. Keep existing content that is still right, and remove what is outdated or repeated. Stay under 4,000 characters.
4. Finish with a short list of the files you changed and anything you could not confirm. Suggest a rule or skill only if the project clearly needs one.
