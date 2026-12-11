# Feature matrix

Status key:

- **Have** — implemented and reachable.
- **Partial** — the UI or a neighboring feature exists; the Teenva model does not own it, or the behavior is weaker than the target in [03-product-target.md](03-product-target.md).
- **Missing** — no equivalent, or only a branding string.

“Teenva model” means a request served by `customendpoint` / `teenva-ai`. “Agent Host” means the Copilot SDK session.

| Capability | Teenva model path | Agent Host in the fork |
| --- | --- | --- |
| Chat in the editor | Have | Have |
| Ask / read-only mode | Have | Have |
| Multi-file edit mode | Have | Have |
| Autonomous agent mode | Partial (Teenva runtime when the adapter is selected) | Have (Copilot SDK) |
| Plan, then wait for approval | Have in the Teenva runtime, with a shell guard | Have |
| Debug mode | Have as a Teenva runtime mode | Missing as a named mode |
| Explicit finish tool | Have (`finish`) | Have |
| Read files, including ranges | Have, capped | Have (`view`) |
| Search the repo | Have, lexical and hashed semantic | Have (`glob`, `grep`) |
| Semantic index owned by Teenva | Partial (`teenva-hash-v1`, local hash, 40 files) | Partial when a Copilot backend is configured |
| Edit that fails closed on a non-unique match | Have | Have (`edit`, `apply_patch`) |
| Terminal with live output | Have | Have |
| Auto-approve reads, gate writes | Partial | Have (sandbox policy) |
| Browser / screenshots | Have in the workbench; hidden from the Teenva model while vision is off | Have |
| Vision on the default model | Missing (`vision: false`) | Depends on the selected model |
| Web fetch | Host tool exists | Have |
| MCP | Have | Have |
| Skills loaded on demand | Have, including user-invoked-only | Have |
| Project rules | Partial (`.teenva/rules`, `AGENTS.md`) | Partial |
| Memories across sessions | Have (`.teenva/memories.md`, 200 line cap) | Missing as a Teenva feature |
| Subagents | Have (`explore`, `review`, resume, interrupt) | Have (`task`) |
| Parallel agents on isolated checkouts | Partial (`best_of_n` refuses until the host can create a worktree) | Have |
| Checkpoints / rollback | Have in the runtime; editor restore keeps the transcript | Have |
| Steer a running turn | Have (next tool boundary) | Partial |
| Hooks a team can script | Have for the Teenva event set | Partial |
| Context compaction | Have in the runtime | Inside Copilot SDK |
| Retry transient provider errors | Have | Inside Copilot SDK |
| Output-limit recovery | Have | Inside Copilot SDK |
| Repeated-tool loop detection | Have | Inside Copilot SDK |
| Per-model tool schema and prompt | Have for the Teenva profiles | Have |
| Fast Tab / next-edit | Partial (provider exists; acceptance score not recorded) | Copilot completions if signed in |
| Bring your own model | Have | Have |
| CLI / headless | Have (`teenva`) | Copilot CLI is the host’s backend |
| Scheduled agents | Gate exists; no live worker | Have |
| Slack / GitHub triggers | Missing | GitHub integration exists for Copilot |
| Voice conversation | Missing | Not Teenva’s |
| Deploy a small app from the agent | Missing | Missing |
| Evals | Runtime tests pass; live task scores are not written | The host consumes Copilot’s SDK |
| Multiplayer steering | Missing | Missing |
| Shell notify on a regex | Missing | Host streams terminal output |
| Minimal forge tools (`git_status`, `diff_stat`, `create_pull_request`, `failing_checks`) | In the runtime. Output cap 8,000. Pull request creation needs approval and does not push | GitHub integrations exist |

## Gaps that still change quality

1. **The editor host does not create a git worktree**, so best-of-N cannot run inside the app.
2. **Vision is off**, so screenshots and image reads stay refused.
3. **Live eval scores** against the real endpoint are not recorded.
4. **A cloud VM** that streams a reviewable diff is not built. The CLI only checks that a review URL was passed.
5. **Forge tools, shell notify, voice, and shared-surface triggers** are still open.
