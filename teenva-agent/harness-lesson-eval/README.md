# Lesson evaluation tasks

Tasks for measuring whether a stored lesson helps the agent. Each task is a folder: `<bank>/<name>/`.

| Path | Content |
| --- | --- |
| `meta.json` | `{"title": "...", "prompt": "..."}` |
| `files/` | The workspace the agent starts with |
| `solution/` | Files that differ in a correct solution |
| `wrong/` | Files that differ in a plausible but incomplete solution |
| `check.mjs` or `check.py` | Hidden check. Runs in the workspace root and exits 0 only when the final code is right |

Names starting with `practice-` are for tuning lesson wording. They are never part of a measured result.

`node --experimental-strip-types harness-lesson-eval/build.ts <bank> [name]` validates the tasks and writes `task.json` files to `--out <dir>`.
