# Where-is search set

Measured 12 December 2026 by `teenva-agent/test/search-eval.test.ts`. The corpus is `teenva-agent/test/fixtures/where-is/`. This is not a live editor session and not a neural embedding comparison.

Lexical search is the editor rule: a source line contains the question as a fixed string. `rg -F -g '*.ts'` on `src/` returns the same files. A hit counts only when that file is the expected file.

Semantic search is the top `teenva-hash-v1` chunk. Terms drop a trailing `ing`, `ed`, `es`, or `s`, and then a trailing `e`, so `restored` and `restore` share a term. The vectors are still a hash of those terms.

## Score

Semantic top-1: 8/8. Literal search of the question on the expected file: 0/8.

| Question | Expected | Literal on expected file | `rg -F` files | Semantic top |
| --- | --- | --- | --- | --- |
| where do we open the database? | `src/db.ts:openDatabase` | miss | `src/notes.ts` | `src/db.ts:openDatabase` |
| where is the session restored? | `src/session.ts:restoreSession` | miss | none | `src/session.ts:restoreSession` |
| where do we redact a secret? | `src/secrets.ts:redactSecrets` | miss | none | `src/secrets.ts:redactSecrets` |
| how is the hook result interpreted? | `src/hooks.ts:interpretHookStdout` | miss | none | `src/hooks.ts:interpretHookStdout` |
| where do we persist the checkpoint? | `src/checkpoint.ts:persistCheckpoint` | miss | none | `src/checkpoint.ts:persistCheckpoint` |
| where do we count a unique match? | `src/edit.ts:uniqueMatchCount` | miss | none | `src/edit.ts:uniqueMatchCount` |
| where do we persist rows? | `src/rows.ts:saveRows` | miss | none | `src/rows.ts:saveRows` |
| where is the icon rendered? | `src/ui.ts:renderIcon` | miss | none | `src/ui.ts:renderIcon` |

`src/notes.ts` contains the first question as a comment. Ripgrep finds that comment and does not find `openDatabase`. The hashed index ranks `openDatabase` first. `src/files.ts` defines `openFile` as a distractor for the same question.

## Code index Recall@K / MRR (15 Dec 2026)

Measured by `teenva-agent/test/code-index-eval.test.ts` using `CodeIndexStore.queryAsync` on the same fixture (neural embedder off; hash + FTS + symbol + local rerank + recency).

| Metric | Score |
| --- | --- |
| Recall@1 | 8/8 (100%) |
| Recall@3 | 8/8 (100%) |
| Recall@5 | 8/8 (100%) |
| MRR | 1.000 |

Helpers live in `teenva-agent/src/code-index/metrics.ts` (`recallAtK`, `meanReciprocalRank`).

## Not measured

Tab accept and dismiss counts. That needs a built editor and a recorded typing session. The live editor task score in [baseline.md](baseline.md) is still unmeasured. Neural embedding accuracy on this fixture (Ollama `qwen3-embedding:4b`) is not part of the default CI suite.
