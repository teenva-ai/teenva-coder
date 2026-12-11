# Teenva AI task tracker

Updated 12 December 2026. Product behavior follows the Teenva editor rules.

`done` is finished. `now` is the open task in the working phase. `blocked` waits on a built editor, an API key, or an external account. `later` is the phase after the one being built.

Working phase: **Phase 6**. `npm test` in `teenva-agent` is 53 passing. The open Phase 6 tasks are blocked on an external account or a worker host. Phase 7 stays later.

## Finished

Phases 1 through 5 are in the runtime and the editor adapter. `teenvaAi.ts` and `systemMessage.ts` are unchanged.

- [x] Phase 1. Headless loop, tools, plan mode with no shell, chat-completions client, editor adapter for `teenva-ai`
- [x] Phase 2. Repo map, rules, skills, tool-result cache
- [x] Phase 3. Approvals, secret redaction, hooks, goals, checkpoint restore that leaves the transcript
- [x] Phase 4. Lexical search by default, `teenva-hash-v1` for questions, Tab on the ghost-text UI, where-is fixture 8/8 versus 0/8 literal
- [x] Phase 5. One writer per root, best-of-N on `createWorktree`, subagent interrupt and resume, steer at the next tool boundary, `remember` capped at 200 lines
- [x] GitHub forge tools: `git_status`, `diff_stat`, `create_pull_request`, `failing_checks`. Outputs are capped. Creating a pull request needs approval and does not push

## Test later

These stay open. They are not the working phase.

- [ ] Record a Tab typing session in the built editor. Accepted suggestions have to be used more often than they are dismissed. Do not invent this score
- [ ] Run the live task set against `teenva-ai` and write real scores into `evals/baseline.md` (blocked on a built app and an API key)
- [ ] Apply a live probe to `teenvaAi.ts` only after **Teenva AI: Probe Model** succeeds and a context-window measurement exists
- [ ] Teach the editor host to create a git worktree. `best_of_n` refuses there until that exists. No git commands until that work is explicitly allowed
- [ ] Run the Phase 5 exit in the built editor: two agents, two worktrees, explore returns a file list and does not modify the tree

## Phase 6 — distribution

The same runtime, reached from outside the chat panel. A cloud VM and a Slack or GitHub app are separate tasks.

- [x] CLI `teenva` calls `runAgent` for a prompt, headless, with no VS Code import. `npm run teenva -- run --message "..."` from `teenva-agent`
- [x] A scheduled run refuses to start when a requested MCP server is missing from the environment allowlist. `teenva schedule --file .teenva/schedule.json --allow name,name`
- [x] A cloud run requires a review link and drops personal secrets from the worker environment. `teenva cloud --review-url <url> --message "..."` prints the link and the worker env keys
- [ ] Slack and GitHub mention triggers (blocked on a workspace app and a repository token)
- [ ] A cloud VM streams events into the Agents window (blocked on a worker host)

**Exit.** A cloud run opens a diff the user can review, and a scheduled run refuses to start if its MCP servers are not on the environment allowlist.

## Phase 7 — extras

Start only after Phase 6 has a CLI and the schedule gate. Pick from eval demand.

- [ ] Side chats that do not write into the main transcript
- [ ] Voice as a short spoken line, with the full answer left in the transcript
- [ ] Live app deploy, with a secret scan before publish
- [ ] Multiplayer steering of one shared run
- [ ] Image generation only when the user asks for an image

## Not building

Computer use, video generation, a canvas runtime, and a full git-host client.
