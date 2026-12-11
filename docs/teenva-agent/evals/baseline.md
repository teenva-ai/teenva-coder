# Baseline

Recorded 12 December 2026, when the Teenva runtime package landed.

## Live editor score

Not measured. Phase 0 needs the same tasks run in the editor against `teenva-ai` and, separately, against the Agent Host. That needs a built Teenva-Code, an API key, and a person to score wrong-file edits. Do not invent those numbers.

Until that pass exists, later phases are compared with the runtime tests below, not with a feeling that chat got better.

The Phase 4 question set is measured separately in [search-where-is.md](search-where-is.md): on that fixture, hashed semantic search is 8/8 and a literal search of the question is 0/8. That is not this live editor score, and the Tab typing session is still unmeasured.

## Runtime tests

`teenva-agent` `npm test`: 17 tests, all passing, no live model.

| Check | Result |
| --- | --- |
| Plan mode `rm` and `bash -c "rm"` do not run | pass |
| 5th identical `read_files` stops the run | pass |
| Output-limit nudge then stop | pass |
| Retryable 500 then success | pass |
| Overflow compaction keeps the latest user message | pass |
| Non-unique edit does not write | pass |
| `finish` refuses an unwritten file | pass |
| Debug `finish` refuses `TEENVA_DEBUG` | pass |
| Checkpoint restore keeps the transcript | pass |
| `finish` blocked on dirty diagnostics | pass |
| Vision off does not return image bytes | pass |
| User-invoked skills stay unloaded | pass |
| Explore and review subagents are context-firewalled | pass |
| `/shell` does not rewrite the command | pass |
| System prompt and tool definitions match the snapshot | pass |

## Still open before Phase 1's exit

The editor does not call this runtime yet. A Teenva model selected in the picker still uses the workbench chat loop. Phase 1 is not done until a Teenva session in the editor shows tool calls and applies an edit through the existing diff UI.
