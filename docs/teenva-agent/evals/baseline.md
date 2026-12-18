# Baseline

Updated 18 December 2026 (small-fix cost P0-B.2.F2). Earlier index baseline: 15 December 2026 against the Teenva code index (SQLite + Tree-sitter + optional neural vectors).

## Live editor score

Not measured. That still needs a built Teenva Coder, an API key, and a person to score wrong-file edits. Do not invent those numbers.

Until that pass exists, later phases are compared with the runtime / retrieval tests below, not with a feeling that chat got better.

## Where-is retrieval (code index)

The 8-query fixture below is a smoke test: it scores 100% and cannot show a regression or a gain. The real measurement is the 91-question set over two real repos in [rag-eval.md](rag-eval.md): editor-local Recall@5 is 65.9% (MRR 0.572) with neural on and 49.5% (MRR 0.436) lexical only; the server mirror is 82.4% (MRR 0.616) with neural on. Live editor task scores are still not measured.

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

## Small-fix cost (P0-B.2.F2)

Recorded 18 Dec 2026. There were no editor `.teenva/sessions/*.metrics.jsonl` files yet (the editor has not been rebuilt and used for real small fixes on this machine). The controlled stand-in is `harness-live/live-small-fix-turns` ("Fix the typo 'recieve' in src/msg.ts"), run five times live against `teenva-ai` with the same metrics format the editor writes. Command: `TEENVA_HARNESS_METRICS_DIR=.teenva/sessions TEENVA_HARNESS_LIVE=1 … npm run harness:live -- --id live-small-fix-turns` then `npm run metrics -- .teenva/sessions`.

| Run | Pass | Turns | Total ms | Model share | Avg TTFT ms | Avg prompt tokens | Cache hit | Tools |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | yes | 4 | 9644 | 100% | 348 | 3980 | 73% | read, edit, finish |
| 2 | yes | 3 | 2573 | 100% | 924 | 3950 | 99% | read, edit, finish |
| 3 | yes | 3 | 2594 | 100% | 928 | 3950 | 99% | read, edit, finish |
| 4 | yes | 5 | 4235 | 100% | 665 | 4034 | 97% | search, edit, finish |
| 5 | yes | 3 | 2572 | 100% | 933 | 3950 | 99% | read, edit, finish |

**Verdict.** All five runs passed the task (maxTurns ≤ 5). Median turns **3**, median wall time **2.6 s** (first run ~9.6 s looked like a cold model). Time outside the model is ~7 ms per session (~0%), so tools and prompt build are not the cost. What dominates is the model itself: ~4k prompt tokens every turn, ~0.3–0.9 s to first token, and a high prefix-cache hit (97–99% after the first run). A small fix is already fast when the model is warm; the next useful cut is a smaller prompt for small tasks (P0-B.7), not fewer tools on this path. Re-run `npm run metrics` on real editor sessions once they exist under a workspace `.teenva/sessions/`.

## Still open

- Live editor task scores vs Cursor on identical tasks
- Production enablement of `TEENVA_CODER_REMOTE_RERANK` / `TEENVA_CODER_PGVECTOR` when models/DB are warm
- Tree-sitter WASM for Svelte/Vue/Kotlin/Swift when shipped upstream (regex extractors are in)
- Real editor small-fix `.metrics.jsonl` sessions (controlled harness numbers above stand in until then)

## Scored agent harness

Knowledge A/B (rule pack on versus off, live `teenva-ai`): harness and 18 tasks are in place; no live run yet. Method, command and result placeholders are in [knowledge-eval.md](knowledge-eval.md).

See `agent-harness.md`. Scripted-driver baseline: 11/11 built-in tasks pass (pass, multi-file, refuse and test rates all 100%). Live model (7 tasks in `harness-live/`, 3 runs per row): 12/21 before server tuning, 27/42 after (see `agent-harness.md`). Scripted compile success (`buildPasses`, 8.7) is 100% (1/1); no live compile rate has been measured yet (`npm run metrics` prints it once sessions carry `buildOk`). Cursor scores are not measured.
