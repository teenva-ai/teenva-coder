# Baseline

Updated 15 December 2026 against the Teenva code index (SQLite + Tree-sitter + optional neural vectors).

## Live editor score

Not measured. That still needs a built Teenva Coder, an API key, and a person to score wrong-file edits. Do not invent those numbers.

Until that pass exists, later phases are compared with the runtime / retrieval tests below, not with a feeling that chat got better.

## Where-is retrieval (code index)

Measured by `teenva-agent/test/code-index-eval.test.ts` on `test/fixtures/where-is/`.

| Metric | Score |
| --- | --- |
| Recall@1 | 8/8 (100%) |
| Recall@3 | 8/8 (100%) |
| Recall@5 | 8/8 (100%) |
| MRR | 1.000 |

Hash-only semantic search on the same fixture remains 8/8 top-1 (see [search-where-is.md](search-where-is.md)). The code-index eval exercises path + symbol + FTS + hash + graph + ref + recency + local rerank via `queryAsync`.

## Runtime tests

`teenva-agent` `npm test`: all passing, no live model required for the suite (neural embedder disabled in unit tests; Ollama used only when explicitly enabled).

| Check | Result |
| --- | --- |
| Plan / loop / checkpoint / subagent guards | pass |
| Code index path/symbol/FTS/hash/graph/ref | pass |
| Tree-sitter AST extract + nested gitignore | pass |
| Multi-hop + alias resolve + Nest/Django/OpenAPI | pass |
| Neural backfill (fake embedder) + Recall@K/MRR | pass |

## Still open

- Live editor task scores vs Cursor on identical tasks
- Production enablement of `TEENVA_CODER_REMOTE_RERANK` / `TEENVA_CODER_PGVECTOR` when models/DB are warm
- Tree-sitter WASM for Svelte/Vue/Kotlin/Swift when shipped upstream (regex extractors are in)
