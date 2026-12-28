# Retrieval eval (Advanced RAG, workstream F)

Measures the retrieval pipeline with numbers, so an improvement is proven and a regression is caught. Two tiers, one question set:

- **Editor-local pipeline** (`teenva-agent/src/code-index`), what a user with any third-party model gets: harness `teenva-agent/test/retrieval-ablation.test.ts`.
- **Teenva backend mirror** (`backend/tnv/utils/code_index.py` `query_index`), what a signed-in Teenva user adds: harness `backend/tests/test_code_index_eval.py`.

Live editor task scores are **still unmeasured** (see "Task-level impact" below). Everything here is offline retrieval quality: did the right file come back in the top K.

Baseline measured 17 December 2026 (UTC, started 02:58) on the code as it was before workstreams A to E landed (a snapshot, see "Frozen baseline").

## The question set

`teenva-agent/test/fixtures/where-is/questions-real.json`: 91 questions with expected files over two real repos, read-only.

| Repo key | Repo | Indexed corpus | Questions |
| --- | --- | --- | --- |
| `editor` | `teenva-coder`: `teenva-agent/src`, `teenva-agent/test` (not `test/fixtures`), `extensions/teenva-agent/src/extension/teenvaAgent` (TypeScript) | 171 files, 1,787 chunks | 51 |
| `backend` | `teenvaai-ai-web/backend`: `tnv/**`, `tests/**` (Python) | 382 files, 8,526 chunks | 40 |

| Class | Questions | Examples |
| --- | --- | --- |
| identifier | 19 | `interpretHookStdout`, `send_with_retry`, `CoderQueue` |
| path | 11 | `plan-guard.ts`, `codingAgentRetryPolicy`, `utils/tool_sandbox.py` |
| error | 16 | `The model stream ended before the reply finished`, `ValueError: at must be in the future.` |
| usage | 16 | `who calls planModeBlockReason`, `references to RateLimiter` |
| concept | 29 | `undo everything the agent changed during a turn`, `ask for a second factor from an authenticator app at sign in` |

Each row has `class` (the intended class, which the per-class tables group by), `path` (the expected file), optional `symbol`, optional `alsoPaths` (other files that are also a correct answer: other call sites, a twin implementation, the same error string in two files), and `evidence`, a literal that must be in the expected file. Scoring is by file: a hit counts when its path is `path` or in `alsoPaths`. A second column, "sym R@5", is the strict path-plus-symbol Recall@5 over the 35 questions that name a symbol.

Ground truth is checked by `retrieval-ablation.test.ts` on every run (every path exists, contains its `evidence`, class labels valid, at least 60 questions, at least 5 per class). Hard cases are on purpose: 29 concept questions whose answer file shares few words with the question ("stop users from using models they are not permitted to use" is `allowlist.py`), error strings (some built from template strings), and usage questions where the definition must not count.

The 8-query `questions.json` stays as a smoke set (`code-index-eval.test.ts`, and the smoke test of the ablation harness).

Ground truth rots when a file is refactored. If the default test run fails on "does not contain evidence", change that row, not the check.

## Train and holdout split

The lane weights were hand-tuned on the 91 questions above, so those numbers are optimistic: the same rows were used to choose the weights and to report them. Every row in `questions-real.json` now has a `split` field (`train` when missing, otherwise `holdout`):

- `train`: the original 91 rows (ids `q001` to `q091`, repos `editor` and `backend`). Weights may be tuned on these.
- `holdout`: 66 rows (ids `h001` to `h066`) written afterwards against two repos that were never used for tuning. They are never to be used to choose weights.

| Repo key | Repo | Indexed corpus | Split | Questions |
| --- | --- | --- | --- | --- |
| `editor` | `teenva-coder` (see above) | see above | train | 51 |
| `backend` | `teenvaai-ai-web/backend` `tnv/**`, `tests/**` (Python) | see above | train | 40 |
| `web` | `teenvaai-ai-web/src` (Svelte and TypeScript web UI; `.ts`, `.svelte`, `.js`; not `node_modules`, `static`) | 1,083 files | holdout | 46 |
| `py2` | the build and knowledge tooling scripts of `teenvaai-ai-web`: `backend/scripts`, `backend/knowledge/tools`, `backend/knowledge/eval`, `scripts/encryption` (Python; small, 6 files) | 6 files | holdout | 20 |

The `web` repo root is `teenvaai-ai-web` and it indexes `src`, so its paths start with `src/`; `py2` shares that root. Both are read-only like the other repos.

| Class | train | holdout | of which `web` | of which `py2` |
| --- | --- | --- | --- | --- |
| identifier | 19 | 12 | 8 | 4 |
| path | 11 | 10 | 7 | 3 |
| error | 16 | 13 | 9 | 4 |
| usage | 16 | 11 | 8 | 3 |
| concept | 29 | 20 | 14 | 6 |
| total | 91 | 66 | 46 | 20 |

The holdout rows are written the same way as the train rows (realistic developer queries, `evidence` that must appear in the expected file, `alsoPaths` where several files are right, concept questions whose answer file shares few words with the question), from the real code that exists today.

Rule: weights are chosen on `train` only and accepted only if `holdout` agrees, meaning the change does not lower holdout Recall@5 or MRR overall or on a class (the Python `py2` and TypeScript `web` sides are read separately). A change that helps train and hurts holdout is overfitting and is rejected. Do not write holdout questions after looking at which ones fail, and do not move rows between splits.

Default runs score only the repos that have train questions (`editor`, `backend`), so existing numbers do not change. Score the holdout by naming the repos: `TEENVA_RETRIEVAL_EVAL_REPOS=web,py2` (editor harness and `tests.test_code_index_eval`). Select rows by `question.split` (TypeScript: `splitOf(question)` from `test/retrieval-corpus.ts`; Python: `q.get('split', 'train')`). The ground-truth test checks that `split` is `train` or `holdout`, at least 6 holdout rows per class (at least 10 concept), at least 10 on `py2`, and that holdout repos are not scored by default.

## How to rerun

Editor (a few seconds without neural; about 20 minutes the first time with it, because the 4B embedder embeds about 10k chunks; add `TEENVA_RETRIEVAL_EVAL_STORE=<dir>` and later runs reuse the vectors):

```bash
cd teenva-coder/teenva-agent
npm run retrieval:eval            # = TEENVA_RETRIEVAL_EVAL=1 node --experimental-strip-types test/retrieval-ablation.test.ts
TEENVA_RETRIEVAL_EVAL_NEURAL=0 npm run retrieval:eval        # lexical configs only (no Ollama)
```

Backend (a few seconds without neural; about 10 minutes with it for the first run, then cached; the Python brute-force neural scan then takes about 8 minutes for the 91 questions):

```bash
cd teenvaai-ai-web/backend
TEENVA_RETRIEVAL_EVAL=1 .venv/bin/python -m unittest tests.test_code_index_eval.HeavyEvalTest
TEENVA_RETRIEVAL_EVAL=1 TEENVA_RETRIEVAL_EVAL_NEURAL=0 .venv/bin/python -m unittest tests.test_code_index_eval.HeavyEvalTest   # no Ollama
```

Both print Markdown tables: overall (Recall@1/3/5/10, MRR, ms/query), Recall@5 by class, MRR by class, by repo, and a list of the questions that did not rank first. Neural configs run only when `qwen3-embedding:4b` answers on `OLLAMA_BASE_URL` / `TEENVA_EMBED_URL`; otherwise they are left out and the run says so. The default `node --test test/*.test.ts` and `unittest discover` run only the fast smoke tests (about 1 s).

| Knob | Editor (env) | Backend (env) |
| --- | --- | --- |
| Heavy run | `TEENVA_RETRIEVAL_EVAL=1` | same |
| Skip neural | `TEENVA_RETRIEVAL_EVAL_NEURAL=0` | same |
| JSON numbers out | `TEENVA_RETRIEVAL_EVAL_OUT=file.json` | same |
| Repos to score | `TEENVA_RETRIEVAL_EVAL_REPOS=editor,backend` | same |
| Frozen copy of the repos | `TEENVA_RETRIEVAL_REPO_ROOTS=editor=/dir,backend=/dir` | same |
| Keep indexes and vectors | `TEENVA_RETRIEVAL_EVAL_STORE=<dir>` | `TEENVA_RETRIEVAL_EVAL_VEC_CACHE=<file.sqlite>` |
| Only some configs | `TEENVA_RETRIEVAL_EVAL_CONFIGS=full,lane:neural` | n/a |
| Score another copy of the code | `TEENVA_RETRIEVAL_SRC=<dir with code-index/ and search-index.ts>` | `TEENVA_RETRIEVAL_CI_PATH=<code_index.py>` |
| Where server wire payloads come from | n/a | `TEENVA_RETRIEVAL_EVAL_WIRE_DIR=<dir with wire-<repo>.json>`, or `TEENVA_RETRIEVAL_EVAL_EXTRACTOR=regex` |

The server harness builds its mirror from the editor's own extraction: it runs `test/retrieval-export-wire.ts`, which dumps exactly what the editor posts to `/agent-tools/code-index/upsert` (`toWireFile` of the real extractor, imports re-resolved). If node or the editor repo is missing it falls back to a small regex extractor written in the test (top-level functions, classes, methods, import lines, call names, one chunk per top-level symbol). **That fallback is not the editor's extractor** and its numbers are not comparable; the table header says which source was used. Neural vectors for the mirror come from the same Ollama model, embedded in batches and cached.

### Weight sweep (backend)

`tests/test_code_index_sweep.py` searches the per-class lane weights (`LANE_WEIGHTS`) offline. Every question is classified and every lane runs once (`code_index.query_lanes`, the per-lane lists `query_index` gives to `_rrf`, before fusion). The lists are cached in memory and in a JSON file; fusing them with any weight table takes microseconds because it calls the production `_rrf`, scored at file level (top 10 hits, Recall@1/5/10, MRR). Stages after fusion (rerank, expansion, recency) are not in the sweep; `verify` re-scores the current and proposed tables through the real `query_index(..., weights=table)`.

Search: coordinate descent per classified class, starting from the current weights, each lane tried at 0, 0.3, 0.5, 0.7, 1, 1.5, 2, 3. A change is kept only if the train objective (MRR + 0.5 * Recall@5) strictly improves (ties: smaller distance from the current weight); passes repeat until nothing changes (at most 4). A class is never all-zero. Canary: Recall@5 of the identifier-labelled questions must not drop on either split (it is 100% today); a candidate that breaks it is rejected. Holdout and Python-only (`backend`, `py2`) numbers are reported next to train, never optimised. `LANE_WEIGHTS` is not changed by the sweep.

```bash
cd teenvaai-ai-web/backend
R=/home/teenva/teenvaai-ai/teenva-coder/.tmp/rag-baseline        # frozen corpus, see below
TEENVA_RETRIEVAL_EVAL_SWEEP=1 TEENVA_RETRIEVAL_EVAL_NEURAL=0 \
TEENVA_RETRIEVAL_REPO_ROOTS=editor=$R/corpus/editor,backend=$R/corpus/backend \
TEENVA_RETRIEVAL_EVAL_WIRE_DIR=$R TEENVA_RETRIEVAL_EVAL_VEC_CACHE=$R/vec-cache.sqlite \
TEENVA_RETRIEVAL_SWEEP_CACHE=/tmp/sweep-cache.json TEENVA_RETRIEVAL_SWEEP_OUT=/tmp/sweep.json \
.venv/bin/python -m unittest tests.test_code_index_sweep.SweepRunTest      # drop NEURAL=0 to include the neural lane
```

| Env var | Meaning |
| --- | --- |
| `TEENVA_RETRIEVAL_EVAL_SWEEP=1` | run the sweep (otherwise only the fast unit tests of the file run) |
| `TEENVA_RETRIEVAL_EVAL_NEURAL=0` | leave the neural lane out; its weights stay as they are |
| `TEENVA_RETRIEVAL_SWEEP_CACHE=<file.json>` | lane lists, reused on the next run (see below) |
| `TEENVA_RETRIEVAL_SWEEP_OUT=<file.json>` | every evaluated candidate (class, pass, lane, value, weights, train and holdout metrics, objective, `rejected`, `accepted`), `current`, `proposed`, per-class `train`/`holdout`/`before`/`after`, Python-only block, canary, `verify`; same top-level names as the editor sweep |
| `TEENVA_RETRIEVAL_SWEEP_VERIFY=0\|1` | re-score current and proposed through `query_index` (default: on when neural is off, off when neural is on because that rescans the vectors) |
| `TEENVA_RETRIEVAL_SWEEP_CACHE_TRUST=1` | keep the cache although `code_index.py` / `code_query_class.py` changed |
| `TEENVA_RETRIEVAL_EVAL_REPOS`, `_REPO_ROOTS`, `_EVAL_WIRE_DIR`, `_EVAL_VEC_CACHE`, `_QUESTIONS`, `_CI_PATH` | as in the eval above |

Cache: entries are keyed by repo and query inside a repo corpus fingerprint (hash of the wire files), and the whole file is dropped when the sources of `code_index.py` or `code_query_class.py` change, so stale lanes are never fused. A rerun with a complete cache builds no mirror and runs no lane. A cache written with neural off gets only the neural lists added when you rerun with neural on (about 8 minutes the first time for the Python scan); a cache with neural lists serves a neural-off run by dropping them. Questions without `split` count as train; holdout repos whose wire payload is not in `TEENVA_RETRIEVAL_EVAL_WIRE_DIR` fall back to the regex extractor (the meta block says which source each repo used).

### Weight sweep (editor)

`test/retrieval-sweep.test.ts` and `test/retrieval-sweep-lib.ts` search the editor's per-class lane weights (`LANE_WEIGHTS` in `query-class.ts`) offline. Every question is classified and every lane (path, symbol, fts, hash, graph, ref, and neural when available) runs once, with the arguments `queryAsync` gives it; the raw ranked lists are cached. Fusing them with any weight table calls `fuseLaneHits` (`store.ts`), which is the same `reciprocalRankFusion` calls as production (six lexical lanes at the class weights, then neural at `[1, weights.neural]`). The fused chunk ranking is collapsed to files (first hit per path) and scored with Recall@1/5/10 and MRR. Rerank, expansion, collapse and the per-file cap are not in the sweep, so its absolute numbers differ from `retrieval:eval`; `TEENVA_RETRIEVAL_SWEEP_VERIFY=1` re-scores current and proposed tables through the real `queryAsync` (flat per-class `laneWeights`).

Search: coordinate descent per classified class (the class that selects the weight table in production, not the question's label), starting from the current weights (`TEENVA_CODER_LANE_WEIGHTS` counts as current), each lane tried at 0, 0.3, 0.5, 0.7, 1, 1.5, 2, 3. A change is kept only if the train objective (MRR + 0.5 * Recall@5) strictly improves (ties: smaller distance from the starting weights); at most 4 passes. A class is never all-zero. Canary: for the identifier class, a candidate that lowers Recall@5 on either split below its starting value (100% on train today) is rejected. Holdout is reported beside train for every accepted step and never used to choose, except through that canary. Questions without `split` count as train. `LANE_WEIGHTS` is not changed by the sweep.

```bash
cd teenva-coder/teenva-agent
R=$PWD/../.tmp/rag-baseline        # frozen corpus for editor and backend (web and py2 are read live)
TEENVA_RETRIEVAL_EVAL_NEURAL=0 TEENVA_RETRIEVAL_REPO_ROOTS=editor=$R/corpus/editor,backend=$R/corpus/backend \
TEENVA_RETRIEVAL_SWEEP_CACHE=/tmp/sweep-cache.json TEENVA_RETRIEVAL_SWEEP_OUT=/tmp/sweep.json npm run retrieval:sweep
# with neural: add TEENVA_RETRIEVAL_EVAL_STORE=<dir with the vectors> and drop NEURAL=0
# the unit tests (no Ollama, synthetic lanes): node --experimental-strip-types --test test/retrieval-sweep.test.ts
```

| Env var | Meaning |
| --- | --- |
| `TEENVA_RETRIEVAL_EVAL_SWEEP=1` | run the sweep (`npm run retrieval:sweep` sets it; otherwise only the fast unit tests of the file run) |
| `TEENVA_RETRIEVAL_EVAL_NEURAL=0` | leave the neural lane out (no Ollama); neural weights stay as they are |
| `TEENVA_RETRIEVAL_EVAL_STORE=<dir>` | keep the indexes and neural vectors between runs, so nothing is re-embedded (same as the ablation) |
| `TEENVA_RETRIEVAL_SWEEP_CACHE=<file.json>` | lane lists per question, reused on the next run (see below) |
| `TEENVA_RETRIEVAL_SWEEP_OUT=<file.json>` | `meta`, `current`, `proposed`, `overall` (before/after per split) and per class: `start`, `proposed`, `before`, `after` (train and holdout metrics), `steps`, and every evaluated candidate (class, pass, lane, value, weights, train and holdout metrics, objective, `rejected`, `accepted`) |
| `TEENVA_RETRIEVAL_SWEEP_VERIFY=1` | also re-score current vs proposed through the full `queryAsync` |
| `TEENVA_RETRIEVAL_SWEEP_CLASSES=concept,error` | only sweep these classes |
| `TEENVA_RETRIEVAL_SWEEP_CACHE_TRUST=1` | keep the cache although `src/code-index/*.ts` or `search-index.ts` changed |
| `TEENVA_RETRIEVAL_EVAL_REPOS`, `_REPO_ROOTS`, `TEENVA_RETRIEVAL_SRC` | as in the eval above |

Cache: entries are keyed by repo and question id inside a fingerprint of the repo corpus and of the retrieval source files, so a stale cache is never fused (hit text is cut to 160 characters; ranks do not depend on it). A rerun with a complete cache indexes nothing and runs no lane (about 20 s for the sweep itself, 157 questions). A cache written with neural off gets only the neural lists added when you rerun with neural on; a cache with neural lists serves a neural-off run by ignoring them.

### Frozen baseline, to compare before and after

The repos keep changing while the pipeline is tuned, and other people add files, so a before/after on the live repos mixes two effects. The baseline therefore lives in `teenva-coder/.tmp/rag-baseline/`:

- `src-editor/` (the `code-index/` directory and `search-index.ts` as they were) and `backend-py/code_index.py`: the old code.
- `corpus/editor`, `corpus/backend`: a copy of the indexed files at 02:58 UTC (it already contains files other workstreams had added by then, such as `query-class.ts`).
- `wire-editor.json`, `wire-backend.json`: the wire export of that corpus. `vec-cache.sqlite`: chunk embeddings. `store-baseline/`: the editor indexes with vectors. `results/*.json|log`: the raw runs below.

To score the new code on the same corpus (apples to apples), run from `teenva-agent` and `backend` respectively:

```bash
R=$PWD/../.tmp/rag-baseline        # from teenva-agent; use the absolute path from backend
TEENVA_RETRIEVAL_REPO_ROOTS=editor=$R/corpus/editor,backend=$R/corpus/backend \
TEENVA_RETRIEVAL_EVAL_STORE=/tmp/rag-after-store TEENVA_RETRIEVAL_EVAL_OUT=/tmp/editor-after.json npm run retrieval:eval

TEENVA_RETRIEVAL_EVAL=1 TEENVA_RETRIEVAL_REPO_ROOTS=editor=$R/corpus/editor,backend=$R/corpus/backend \
TEENVA_RETRIEVAL_EVAL_WIRE_DIR=$R TEENVA_RETRIEVAL_EVAL_VEC_CACHE=$R/vec-cache.sqlite \
TEENVA_RETRIEVAL_EVAL_OUT=/tmp/backend-after.json .venv/bin/python -m unittest tests.test_code_index_eval.HeavyEvalTest
```

Then run again without the frozen variables for the live repos. The baseline JSON files have the same shape, so a diff is a few lines of script.

## BASELINE (old code, 91 questions)

All numbers are file-level. "neural on" means `qwen3-embedding:4b` through Ollama, the model the plan uses. The old editor code embeds queries without an instruction and the old server does the same, so neither tier is measured with the embedding query prefix yet.

### Editor-local pipeline (third-party-model user), `queryAsync`

| Config | R@1 | R@3 | R@5 | R@10 | MRR | sym R@5 | ms/query |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **full pipeline, neural on** | 49.5% | 63.7% | 65.9% | 70.3% | 0.572 | 18/35 | 117 |
| full pipeline, neural off | 38.5% | 47.3% | 50.5% | 52.7% | 0.432 | 19/35 | 9 |
| lexical lanes fused (`query()`, no neural, no rerank) | 39.6% | 48.4% | 49.5% | 50.5% | 0.436 | 19/35 | 8 |
| lexical + local rerank | 38.5% | 46.2% | 51.6% | 53.8% | 0.430 | 19/35 | 8 |
| lexical + neural, no rerank | 35.2% | 57.1% | 65.9% | 69.2% | 0.485 | 19/35 | 118 |
| lexical + neural + local rerank | 48.4% | 63.7% | 65.9% | 69.2% | 0.565 | 19/35 | 119 |
| path lane alone | 8.8% | 9.9% | 9.9% | 9.9% | 0.093 | 0/35 | 0.1 |
| symbol lane alone | 20.9% | 20.9% | 20.9% | 20.9% | 0.209 | 19/35 | 0.0 |
| fts lane alone | 30.8% | 38.5% | 42.9% | 44.0% | 0.356 | 17/35 | 0.2 |
| hash lane alone | 9.9% | 19.8% | 35.2% | 40.7% | 0.187 | 14/35 | 58 |
| graph lane alone | 2.2% | 9.9% | 9.9% | 9.9% | 0.060 | 0/35 | 0.4 |
| ref lane alone | 20.9% | 20.9% | 20.9% | 20.9% | 0.209 | 19/35 | 0.0 |
| neural lane alone | 24.2% | 42.9% | 45.1% | 49.5% | 0.339 | 3/35 | 106 |
| *experiment: full pipeline, neural on, exact scan instead of the LSH prefilter* | 51.6% | 78.0% | **82.4%** | 85.7% | **0.643** | 18/35 | 108 |
| *experiment: neural lane alone, exact scan* | 34.1% | 63.7% | 73.6% | 83.5% | 0.508 | 14/35 | 97 |

The two experiment rows set `ANN_BRUTE_LIMIT` high in a copy of the old `vector-store.ts` so every query scans all vectors exactly. Same vectors, same fusion: **the old sign-bit LSH prefilter costs about 16 points of Recall@5 and 0.07 MRR** on these repos (it only engages above 800 rows; the backend repo has 8.5k). Whatever replaces it must be measured against 82.4% / 0.643, not against 65.9%.

Recall@5 / MRR by class:

| Config | identifier (19) | path (11) | error (16) | usage (16) | concept (29) |
| --- | --- | --- | --- | --- | --- |
| full, neural on | 100% / 0.974 | 81.8% / 0.666 | 81.3% / 0.750 | 62.5% / 0.436 | 31.0% / 0.249 |
| full, neural off | 100% / 1.000 | 90.9% / 0.533 | 81.3% / 0.781 | 18.8% / 0.091 | 3.4% / 0.015 |
| lexical (`query()`) | 100% / 1.000 | 90.9% / 0.609 | 81.3% / 0.781 | 12.5% / 0.070 | 3.4% / 0.011 |
| lexical + local rerank | 100% / 1.000 | 90.9% / 0.533 | 81.3% / 0.781 | 12.5% / 0.044 | 10.3% / 0.035 |
| lexical + neural | 100% / 0.789 | 81.8% / 0.602 | 81.3% / 0.594 | 56.3% / 0.361 | 34.5% / 0.248 |
| lexical + neural + rerank | 100% / 0.974 | 90.9% / 0.685 | 81.3% / 0.750 | 50.0% / 0.332 | 34.5% / 0.279 |
| neural lane alone | 47.4% / 0.382 | 54.5% / 0.500 | 43.8% / 0.328 | 56.3% / 0.338 | 34.5% / 0.257 |

By repo, full pipeline (Recall@5 / MRR): neural on `editor` 78.4% / 0.673, `backend` 50.0% / 0.443; neural off `editor` 58.8% / 0.486, `backend` 40.0% / 0.362.

### Server mirror (Teenva-backend user), `query_index` with neural on

Built from the editor's real wire payloads, old `code_index.py`, no rerank model configured.

| Config | R@1 | R@3 | R@5 | R@10 | MRR | ms/query |
| --- | --- | --- | --- | --- | --- | --- |
| **`query_index`, neural on** | 48.4% | 68.1% | 82.4% | 89.0% | 0.616 | 539 |
| `query_index`, neural off | 39.6% | 47.3% | 48.4% | 49.5% | 0.430 | 20 |
| `query_index` + `rerank_hits` (lexical fallback) | 52.7% | 79.1% | 82.4% | 87.9% | 0.653 | 626 |
| path lane alone | 8.8% | 9.9% | 9.9% | 9.9% | 0.093 | 0.3 |
| symbol lane alone | 20.9% | 20.9% | 20.9% | 20.9% | 0.209 | 0.2 |
| fts lane alone | 30.8% | 38.5% | 42.9% | 44.0% | 0.356 | 0.4 |
| hash lane alone | 9.9% | 19.8% | 35.2% | 40.7% | 0.187 | 214 |
| graph lane alone | 2.2% | 9.9% | 9.9% | 9.9% | 0.060 | 0.6 |
| ref lane alone | 20.9% | 20.9% | 20.9% | 20.9% | 0.209 | 0.2 |
| neural lane alone | 34.1% | 61.5% | 74.7% | 85.7% | 0.510 | 523 |

Recall@5 / MRR by class:

| Config | identifier (19) | path (11) | error (16) | usage (16) | concept (29) |
| --- | --- | --- | --- | --- | --- |
| `query_index`, neural on | 100% / 1.000 | 90.9% / 0.606 | 100% / 0.812 | 50.0% / 0.212 | 75.9% / 0.482 |
| `query_index`, neural off | 100% / 1.000 | 90.9% / 0.609 | 81.2% / 0.781 | 6.2% / 0.039 | 3.4% / 0.011 |
| + `rerank_hits` (lexical) | 100% / 1.000 | 90.9% / 0.621 | 100% / 0.927 | 62.5% / 0.259 | 69.0% / 0.503 |
| neural lane alone | 84.2% / 0.726 | 72.7% / 0.443 | 75.0% / 0.543 | 62.5% / 0.239 | 75.9% / 0.524 |

By repo, `query_index` neural on (Recall@5 / MRR): `editor` 86.3% / 0.639, `backend` 77.5% / 0.586.

### What the baseline says, per tier

- **Third-party-model user, no Ollama (lexical only): 49.5% Recall@5, MRR 0.43.** It is perfect for identifiers and fails on questions in words: usage 12.5%, concept 3.4%.
- **Third-party-model user with local Ollama embeddings: 65.9%, MRR 0.57.** About 82% if the LSH prefilter is fixed. This is the largest cheap win in the baseline.
- **Teenva-backend user: 82.4%, MRR 0.62** from the server alone (the neural lane is exact there, but it costs about 0.2 s a query on the 1.8k-chunk repo and 0.9 s on the 8.5k-chunk repo, because it scans every vector in Python).
- Neural on versus off is worth +15 to +34 points of Recall@5 depending on the tier, and the whole gain is in usage and concept questions. Identifier and path questions do not need it.

## AFTER (workstreams A to F integrated, same frozen corpus, 91 questions)

Same corpus, same questions, same Ollama embedder (`qwen3-embedding:4b`) as the baseline.

### Server mirror (`query_index`, neural on), after the weight tuning

| config | Recall@5 | Recall@10 | MRR |
|---|---|---|---|
| full | 82.4% -> 90.1% | 89.0% -> 96.7% | 0.616 -> 0.700 |
| neural off | 48.4% -> 86.8% | | 0.430 -> 0.676 |

Usage Recall@5 50% -> 100%; error stays 100%; path MRR 0.61 -> 0.88. Concept is 75.9% -> 72.4%, slightly below baseline, left untuned.

### Editor-local pipeline (`queryAsync`, third-party-model user, local Ollama embeddings), tuned weights

Baseline -> after, with the tuned lane weights (concept: fts 2, hash 0.5, graph 0.5, ref 0.5, neural 2; error: neural 1). A first run with the earlier weights is kept as `editor-after.json`; the tuned run is `editor-after-tuned.json`.

| config | R@1 | R@5 | R@10 | MRR |
|---|---|---|---|---|
| full pipeline | 49.5 -> 50.5 | 65.9 -> 85.7 | 70.3 -> 90.1 | 0.572 -> 0.646 |
| full, neural off (no Ollama) | 38.5 -> 49.5 | 50.5 -> **81.3** | 52.7 -> 89.0 | 0.432 -> 0.617 |
| lexical lanes only (`query()`) | 39.6 -> 51.6 | 49.5 -> 86.8 | 50.5 -> 87.9 | 0.436 -> 0.663 |
| lexical + neural fused, no rerank | 35.2 -> 50.5 | 65.9 -> 92.3 | 69.2 -> 97.8 | 0.485 -> 0.675 |
| lexical + neural + local rerank | 48.4 -> 50.5 | 65.9 -> 90.1 | 69.2 -> 95.6 | 0.565 -> 0.672 |
| neural lane alone | 24.2 -> 46.2 | 45.1 -> 79.1 | 49.5 -> 83.5 | 0.339 -> 0.609 |
| fts lane alone | 30.8 -> 48.4 | 42.9 -> 76.9 | 44.0 -> 81.3 | 0.356 -> 0.596 |

Recall@5 by class, full pipeline (baseline -> tuned): identifier 100 -> 100, path 81.8 -> 100, error 81.2 -> 75.0, usage 62.5 -> 81.2, concept 31.0 -> 79.3.
Neural off (the no-Ollama tier): identifier 100 -> 100, path 90.9 -> 100, error 81.2 -> **100**, usage 18.8 -> 81.2, concept 3.4 -> 51.7.

What the tuning changed (first weights -> tuned weights): neural off Recall@5 69.2% -> 81.3%, MRR 0.541 -> 0.617 (error 81 -> 100, concept 24 -> 52). With neural on, Recall@5 is unchanged at 85.7%, MRR 0.635 -> 0.646.

### Fix: neighbours no longer outrank answers (17 Dec 2026, after the table above)

A stage-by-stage ablation of `queryAsync` (run with `TEENVA_RETRIEVAL_EVAL_STAGES=1`, which adds the `stage:*` and `weights:*` configs) found the cause of the gap between `lexical+neural` (92.3%) and the full pipeline (85.7%):

| variant (Recall@5 / Recall@10 / MRR) | result |
|---|---|
| every stage on | 85.7 / 90.1 / 0.646 |
| no parent and no related expansion | 87.9 / 91.2 / 0.658 |
| parents only | **90.1 / 92.3 / 0.667** |
| related only | 83.5 / 90.1 / 0.638 |
| no collapse | 83.5 / 90.1 / 0.638 (collapse helps, it merges duplicates) |
| no rerank | 75.8 / 84.6 / 0.620 (rerank helps) |

Related-file neighbours were scored `0.75 x` the hit they were found through. RRF scores of ranks 1 to 10 are close together, so a neighbour of the top hit outscored the real answers at ranks 3 to 10. Parent hits are fine and add about 2 points.

Change: `demoteRelated` (`teenva-agent/src/code-index/collapse.ts`, Python twin `demote_related` in `code_context.py`) runs after the rerank and before the collapse. Neighbours keep their relative order but never score above the weakest of the first `limit` retrieved hits, so they only fill free tail slots. The server applies the same rule in `finalize_query` (the server ranking in the numbers above did not include expansion, so those numbers did not change).

Second change: the editor's concept class uses neural weight 1.5 (the server stays at 2). Editor eval: 1.5 gives Recall@5 91.2 / Recall@10 93.4, 1 gives 92.3 / 95.6 but loses 7 points of concept recall, 2 gives 90.1 / 90.1. On the server the same 2 -> 1.5 change costs concept Recall@5 75.9 -> 62.1, so the two sides are tuned separately.

Editor result after both changes (baseline -> now):

| config | R@1 | R@5 | R@10 | MRR |
|---|---|---|---|---|
| full pipeline | 49.5 -> 50.5 | 65.9 -> **91.2** | 70.3 -> **93.4** | 0.572 -> **0.670** |
| full, neural off (no Ollama) | 38.5 -> 49.5 | 50.5 -> **84.6** | 52.7 -> 89.0 | 0.432 -> 0.652 |

By class, full pipeline Recall@5 / MRR: identifier 100 / 1.00, path 100 / 0.76, error 81 / 0.70, usage 100 / 0.43 (baseline 62.5 / 0.436), concept 83 / 0.54 (baseline 31 / 0.249). Neural off: error 100, usage 100, concept 52. Result file: `.tmp/rag-baseline/results/editor-after-demote.json`.

### Fix: plain-sentence error messages are classified as errors (17 Dec 2026)

Cause of the 81% error recall with neural on: most error questions are plain sentences ("The request exceeded the model context window", "path is outside the workspace"). They have no `SomeError:` prefix, the classifier called them concept, and concept gives neural a high weight. Changing the error weights had no effect for that reason.

Change: both classifiers (`query-class.ts`, `code_query_class.py`) now treat a statement as an error message when it says a state or a failure (`is not ...`, `has no`, `do not match`, `exceeded`, `requires`, `already used`, `matched 2 time(s)`, a leading `Error:`, or two sentences) and does not start like a question or a request (`QUESTION_START`, and a new `IMPERATIVE_START` list: stop, keep, undo, let, retry, ...). The shared fixture grew from 37 to 49 rows, including concept guards such as "stop users from using models they are not permitted to use" and "what happens when the token is expired".

Classifier agreement with the labelled class: 75 of 91 -> 89 of 91 (the other two are path labels on a bare name).

| | before | after |
|---|---|---|
| Editor full pipeline Recall@5 / Recall@10 / MRR | 91.2 / 93.4 / 0.670 | **94.5 / 94.5 / 0.708** |
| Editor error Recall@5 / MRR | 81 / 0.70 | **100 / 0.92** |
| Editor neural off, Recall@5 / MRR | 84.6 / 0.652 | 84.6 / 0.667 |
| Server full Recall@5 / Recall@10 / MRR | 90.1 / 96.7 / 0.700 | **91.2 / 97.8 / 0.732** |
| Server error MRR | 0.885 | **1.000** |

Identifier, path, usage and concept are unchanged on both sides. Result files: `editor-after-errclass.json`, `backend-after-errclass.json`.

Open points:
- `lexical+neural` fused without expansion still reaches Recall@10 97.8% against 94.5%: the rerank and the per-file cap in the full pipeline cost a few ranks at the tail.
- The editor-side lexical lanes are now above 86% Recall@5 on this corpus; a part of that is the corpus (the questions were written against these repos), so treat absolute numbers as relative to the baseline.
- Earlier result files: `editor-after.json` (first weights), `editor-after-tuned.json`, `backend-after-tuned.json`.

### Fix: usage ordering, path matching, tail ranks (17 Dec 2026)

Three defects from "Per-class weaknesses" fixed in both tiers (editor `teenva-agent/src/code-index/{collapse,store,query-class}.ts`, server `backend/tnv/utils/{code_index,code_query_class}.py`). No lane weight was touched. Same frozen corpus, same 91 questions, `qwen3-embedding:4b` from the cached vectors for the neural rows. Result files in `/tmp/fx/` (`ed-before-n1.json`, `ed-a1-n1.json`, `be-before-n1.json`, `be-a1-n1.json` and the `n0` pairs for neural off).

1. **Usage ordering.** The symbol lane and the ref lane both return the definition of X first, so for "who calls X" the definition fused to rank 1 (usage MRR 0.43 with Recall@5 100%). After fusion, for class usage with identifiers the query names, a hit that overlaps the definition span of that identifier (`symbols` row, same file) moves to just after the last hit from a file that references it (`refs` row, or a ref-lane hit). Nothing is dropped, nothing else moves, scores of the moved hit are capped at the last call site's so the order survives a sort. Editor: `demoteDefinitions` (collapse.ts) applied by `orderForQuery` after the collapse, and in `query()`; server: `demote_definitions` in `query_index` (a definition that would fall past `limit` takes the last slot). Switch `TEENVA_USAGE_ORDER=off` (editor and server env), default on.
2. **Path lane.** New `pathMatchScore` (TS) / `path_match_score` (Python): 100 for the whole path, a path suffix (`extraTools/codeIntelTools.ts` matches `src/extraTools/codeIntelTools.ts`, and the same file name in another directory only scores 60), a file path that is the tail of a longer needle (absolute path, `../x/y.ts`), and the basename with or without its extension (`turn-timing` is `turn-timing.ts`, not `turn-timing.test.ts`); 90 for the same name with other separators (`planGuard.ts` for `plan-guard.ts`); 80 prefix; 50 and 40 contains; 35 a substring of the name ignoring separators (`codingAgentPlanGuard.ts` for `plan-guard.ts`). The old server scorer gave any file with the same basename 100 whatever its directory. The classifier drops leading `./` and `../` from extracted paths (both twins). Second part: weighted fusion flattens the path lane's score margin to a rank, so with neural on a neural hit on the longer name still took rank 1 (`plan-guard.ts` -> `codingAgentPlanGuard.ts`). For class path, or one token that is a file name (`turn-timing`, labelled path but classed concept), files that match exactly (at most 4) are pinned to the front, and a named file without a hit gets a path hit (`pinExactPaths` / `pin_exact_paths`). Switch `TEENVA_PATH_PIN=off`. Identifier is untouched (100% / 1.000 in every run).
3. **Tail ranks (editor only).** The ablation (`TEENVA_RETRIEVAL_EVAL_STAGES=1`) put the gap in the seed, not in the rerank or the per-file cap: `pipeline: seed only` already had Recall@10 94.5% like the full pipeline, and `no rerank` / `no collapse` do not change it. Cause: concept uses neural weight 1.5 against 1 for the lexical list, RRF only sees ranks, so the ten best neural hits outrank a full-text hit at lexical rank 2 to 5 and push it out of the list (the three lost questions: "keep edits inside the project folder", "how does the agent know tests were run", "undo everything the agent changed"; lexical+neural at equal weight has them at ranks 7 and 8). Fix: `keepTail` (collapse.ts) takes the equal-weight lexical + neural fusion, and every file in its first `limit` hits that is missing from the final list takes a slot from the bottom of the list (never ranks 1 to 5, never a file the balanced list also ranks, at most 3 per query). Only when neural hits exist and the class neural weight is not 1. Ranks 1 to 5 cannot change, so Recall@1/3/5 are untouched by construction. Switch `TEENVA_TAIL_KEEP=off`. The server needs nothing: `query_index` has no rerank or file cap between fusion and the cut and its Recall@10 was already 97.8%.

Before -> after, per class, Recall@1 / @5 / @10 in % and MRR (a value without an arrow did not change). Full pipeline, 91 questions.

Editor `queryAsync`, neural on:

| class (n) | R@1 | R@5 | R@10 | MRR |
|---|---|---|---|---|
| identifier (19) | 100.0 | 100.0 | 100.0 | 1.000 |
| path (11) | 54.5 -> 100.0 | 100.0 | 100.0 | 0.758 -> 1.000 |
| error (16) | 87.5 | 100.0 | 100.0 | 0.917 |
| usage (16) | 0.0 -> 56.2 | 100.0 | 100.0 | 0.427 -> 0.760 |
| concept (29) | 37.9 | 82.8 | 82.8 -> 93.1 | 0.538 -> 0.548 |
| all (91) | 54.9 -> 70.3 | 94.5 | 94.5 -> 97.8 | 0.708 -> 0.799 |

Editor, neural off (no Ollama):

| class (n) | R@1 | R@5 | R@10 | MRR |
|---|---|---|---|---|
| identifier (19) | 100.0 | 100.0 | 100.0 | 1.000 |
| path (11) | 81.8 -> 100.0 | 100.0 | 100.0 | 0.886 -> 1.000 |
| error (16) | 100.0 | 100.0 | 100.0 | 1.000 |
| usage (16) | 0.0 -> 93.8 | 100.0 | 100.0 | 0.500 -> 0.969 |
| concept (29) | 10.3 | 51.7 | 65.5 | 0.273 |
| all (91) | 51.6 -> 70.3 | 84.6 | 89.0 | 0.667 -> 0.763 |

Server `query_index`, neural on:

| class (n) | R@1 | R@5 | R@10 | MRR |
|---|---|---|---|---|
| identifier (19) | 100.0 | 100.0 | 100.0 | 1.000 |
| path (11) | 81.8 -> 100.0 | 90.9 -> 100.0 | 100.0 | 0.877 -> 1.000 |
| error (16) | 100.0 | 100.0 | 100.0 | 1.000 |
| usage (16) | 0.0 -> 93.8 | 100.0 | 100.0 | 0.500 -> 0.969 |
| concept (29) | 27.6 | 75.9 | 93.1 | 0.481 |
| all (91) | 57.1 -> 75.8 | 91.2 -> 92.3 | 97.8 | 0.732 -> 0.829 |

Server, neural off:

| class (n) | R@1 | R@5 | R@10 | MRR |
|---|---|---|---|---|
| identifier (19) | 100.0 | 100.0 | 100.0 | 1.000 |
| path (11) | 81.8 -> 100.0 | 100.0 | 100.0 | 0.871 -> 1.000 |
| error (16) | 100.0 | 100.0 | 100.0 | 1.000 |
| usage (16) | 0.0 -> 93.8 | 100.0 | 100.0 | 0.500 -> 0.969 |
| concept (29) | 20.7 | 58.6 | 62.1 | 0.332 |
| all (91) | 54.9 -> 73.6 | 86.8 | 87.9 | 0.684 -> 0.782 |

Attribution of the tail fix, editor neural on, `TEENVA_TAIL_KEEP=off` against on: Recall@10 94.5% -> 97.8% (concept 82.8 -> 93.1, three questions, all at rank 10), MRR 0.796 -> 0.799; everything else is identical. The three questions now sit at rank 10, so a larger `limit` or a tighter fusion is the next step if they should rank higher.

No class lost a question at Recall@5, identifier stays 100% in all four runs. Left open: usage MRR is 0.76 and not 0.97 on the editor with neural on because the call sites are then ordered by the neural-tilted fusion (the expected call site is at rank 2 or 3 in 7 of 16 questions, behind another file that also references the symbol); concept is the same as before (those are the lane weights, left to the tuning step). The weight sweeps (`retrieval:sweep`, `test_code_index_sweep.py`) fuse cached lane lists and do not see the three final steps; to score what production returns, apply `orderForQuery` / `_order_for_query` on their fused list or compare with the three switches off (`query_lanes` equals `query_index` only with `TEENVA_USAGE_ORDER=off TEENVA_PATH_PIN=off`, which that test now sets).

## Per-class weaknesses (what to tune)

1. **concept (29 of 91): the biggest gap.** Lexical lanes find 3.4% in the top 5. Neural brings 31% (editor, LSH) to 76% (server, exact). The hash lane is 13.8% alone. The local rerank lifts lexical concept recall to 10% but cannot fix an empty candidate list. Neural quality, a query-side instruction, and the lane weights for concept (neural heavy) are where the points are. Failure shape: the answer file uses none of the question's words (`allowlist.py` for "models they are not permitted to use"), and tests or sibling files with matching words outrank it (`tests/test_coder_runtime.py`, `codingAgentPlanGuard.ts` before `plan-guard.ts`).
2. **usage (16): the ref lane returns nothing for a sentence.** "who calls X" gets 0% from the ref lane alone and 12.5% from all lexical lanes; the first hit is nearly always the definition of X. The lane strips the whole query to one token, so the sentence never matches. The fix is to extract the identifier from the query (3.3.F3) and to rank call sites above the definition when the class is usage. Neural alone gets 56 to 63%.
3. **error (16): 81% lexical, 100% with neural on the server.** Misses are long messages (`memories.md is at its 200 line cap...`, built from a template string in the source), messages with an exception prefix (`ValueError: at must be in the future.`), and quoted text that is split across string pieces. FTS ANDs up to 8 terms, so one term the source does not have returns nothing (many rows show "(no hits)" in the old per-query output). An OR fallback and a phrase query (3.2.F3 / 3.2.B3) are the fix.
4. **path (11): 82 to 91%, and neural makes it worse** (full pipeline 81.8% with neural against 90.9% without). Misses: a basename that is a substring of a longer name (`plan-guard.ts` ranks `codingAgentPlanGuard.ts` first), and suffix paths (`extraTools/codeIntelTools.ts` ranks `register.ts` first). Neural weight for the path class should be low (the plan already has 0.3).
5. **identifier (19): solved (100%).** Keep it 100%: it is the regression canary for any weight change.
6. **Local rerank is not a clear win by itself.** On lexical candidates it moves Recall@5 by +2 points and MRR by -0.006. After fusion with neural it raises Recall@1 from 35% to 48% and MRR from 0.485 to 0.565, because the RRF scores are nearly flat and the overlap bonus breaks ties. On the server, the lexical `rerank_hits` fallback gives +4 points of Recall@1 and +0.04 MRR, and costs ~90 ms. A real reranker should be judged against these rows.
7. **Latency is the embedding of the query:** ~100 ms editor-local (Ollama), ~230 ms (1.8k chunks) to ~930 ms (8.5k chunks) on the server (embed plus brute force in Python). Lexical-only is 8 ms editor-side.
8. **The Python repo is harder than the TypeScript one** (50% against 78% editor-local; 77.5% against 86.3% on the server). Python files have long modules and many near-name helpers; the ref and graph lanes are weaker there.
9. **Server defect found while building the harness:** the editor can send two chunks with the same `(symbol, start_line)` (for example two endpoints on one line; 2 editor files and 44 backend files do it). When neural vectors are attached, `_replace_vectors` inserts both into `vectors` which has `UNIQUE (path, start_line, symbol)`, raises `sqlite3.IntegrityError`, and the upsert call fails with an error for the whole batch. The harness sends the vector only for the first of a duplicate pair. It needs `INSERT OR REPLACE`/`OR IGNORE` or a dedupe in `_replace_vectors` (workstream E).

## Task-level impact (3.15.F4)

**Harness wiring done (18 Dec 2026).** `TEENVA_HARNESS_RETRIEVAL=off|local|backend` builds a `CodeIndexStore` from `task.files`, packs hits with `context-pack`, and prepends a labelled block to the first user message (`teenva-agent/src/harness/retrieval.ts`, wired in `runner.ts`). Lexical-only by default (`TEENVA_HARNESS_RETRIEVAL_NEURAL=1` for the neural lane). `backend` also calls `/agent-tools/code-index/query` when `TEENVA_HARNESS_USER_ID` / `TEENVA_HARNESS_REPO_ID` are set.

**Lane weights (same day):** identifier `path` 1.5→1.7 and usage `path` 0.7→1.0 on editor + server twins; server `keep_tail` now mirrors editor `keepTail` for neural-imbalanced fusion (`TEENVA_TAIL_KEEP=off` disables). Override further with `TEENVA_CODER_LANE_WEIGHTS`.

**Still not measured live:** pass-rate / wrong_file deltas with retrieval on vs off. Run:

```bash
cd teenva-coder/teenva-agent
TEENVA_HARNESS_LIVE=1 TEENVA_HARNESS_RETRIEVAL=off  npm run harness:live -- --out /tmp/rag-off
TEENVA_HARNESS_LIVE=1 TEENVA_HARNESS_RETRIEVAL=local npm run harness:live -- --out /tmp/rag-on
```

Compare `wrong_file`, turns, and pass rate. Prefer 10–15 retrieval-sensitive tasks (prompt does not name the file) plus the existing control tasks.

1. **Tasks that need retrieval.** Add 10 to 15 tasks to `harness-live/` in a workspace with 30 or more files where the prompt does not name the file. Judge with `allowedPaths`, `fileContains`, `maxTurns`.
2. **Arms.** (a) retrieval off; (b) `TEENVA_HARNESS_RETRIEVAL=local`; (c) `=backend` when signed in. 3 runs per task per arm, temperature 0.
3. **Record per run:** passed, turns, tool calls before first edit, wrong-file edits, tokens, wall time.
4. **Retrieval side metrics.** Editor: `.teenva/index/retrieval.jsonl` + `summarizeRetrievalLog`. Server: `code_index_metrics.py`.

## Server query observability (3.15.B2)

`backend/tnv/utils/code_index_metrics.py`: `record_query(user_id_hash, repo_id_hash, query_class, lanes_used, hit_count, took_ms, neural_used, rerank_used)` appends one JSON line to `query-metrics.jsonl` in the code-index directory (no query text, ids hashed with `hash_id`, size-capped with two rotated backups, never raises). `summarize(path)` returns p50/p95 latency, mean hits and zero-hit rate overall and per class, lane counts, neural and rerank rates. `metrics_snapshot()` adds in-process counters and the last 512 latencies and is JSON-ready for a GET route. The router (lead) must call `record_query` after each `/code-index/query`; until then the file stays empty.

## What this does not tell you

- Only the editor-local pipeline and `query_index` are scored; the web RAG (`retrieval/utils.py`) is not.
- Class labels are the intended class, not the classifier's output. When the editor store reports `queryClass`, the heavy run prints the agreement with the labels.
- Recency is neutralised (every file gets the same old mtime), so the recency and active-file boosts are not measured.
- Ground truth is one file (plus `alsoPaths`) per question; a question can have other useful files that do not count.
- 91 questions: a difference of one question is 1.1 points. Read per-class numbers (5 to 29 questions) as direction, not decimals.
- Neural runs depend on the local Ollama model and are not bit-for-bit repeatable across machines.

## Weight tuning, backend (17 Dec 2026)

Worker TB. Tier: server `backend/tnv/utils/code_query_class.py` `LANE_WEIGHTS`. Corpus: frozen `editor` and `backend` (`.tmp/rag-baseline`), `web` and `py2` copied once to a frozen directory (`/tmp/tb/frozen`, because live `py2` was being edited by someone else during the run; regex extractor for both). 91 train and 66 holdout questions, `qwen3-embedding:4b` through Ollama, cached lane lists plus real `query_index` with the final steps (usage ordering, path pin) ON.

**Result: one weight changed, concept `hash` 0.5 -> 0.1. Everything else is an honest no-change.**

### What changed in the harness

`tests/test_code_index_sweep.py` now applies `_order_for_query` (usage ordering, exact-path pin) after `_rrf`, through `order_final` on a lexical mirror (`<repo>__order`), so the sweep objective is what production returns. Check: the sweep's current-table numbers equal the real `query_index` numbers (train neural on 92.3 / 97.8 / 0.829, neural off 86.8 / 87.9 / 0.782, same question by question: 0 rank differences). The cache keeps `end_line` and the text length of each hit (the usage ordering reads the span; `_rrf` keeps the longer-text twin); cache version 2. Env `TEENVA_RETRIEVAL_SWEEP_ORDER=0` turns the step off. New test `test_fusion_plus_final_order_matches_query_index_with_the_switches_on` restores a real check (fusion plus ordering equals `query_index` with the switches ON, and the ordering is not a no-op); the old switches-off equality test stays. New `TunedWeightTableTest` in `tests/test_code_index_lanes.py` pins the table structure.

### Accepted change (before -> after, real `query_index`)

Only concept changes, so the other class rows are identical. Two neural-on runs of the final table gave 0 rank differences over 157 questions (also for today's table): no nondeterminism seen.

| | split | R@1 | R@5 | R@10 | MRR |
|---|---|---|---|---|---|
| concept (30) neural on | train | 30.0 -> 40.0 | 76.7 -> 80.0 | 93.3 | 0.498 -> 0.563 |
| concept (30) neural off | train | 23.3 -> 30.0 | 60.0 | 63.3 | 0.354 -> 0.409 |
| concept (26) neural on | holdout | 61.5 | 96.2 | 96.2 | 0.745 -> 0.760 |
| concept (26) neural off | holdout | 50.0 | 69.2 | 73.1 | 0.559 -> 0.566 |
| all (91) neural on | train | 75.8 -> 79.1 | 92.3 -> 93.4 | 97.8 | 0.829 -> 0.851 |
| all (91) neural off | train | 73.6 -> 75.8 | 86.8 | 87.9 | 0.782 -> 0.800 |
| all (66) neural on | holdout | 80.3 | 97.0 | 98.5 | 0.872 -> 0.878 |
| all (66) neural off | holdout | 77.3 | 86.4 | 89.4 | 0.806 -> 0.809 |
| Python only (40 train) on / off | train | 75.0 | 92.5 / 82.5 | 97.5 / 82.5 | 0.829 -> 0.831 / 0.780 |
| Python only (20 holdout py2) on / off | holdout | 90.0 / 80.0 | 100 | 100 | 0.950 / 0.875 -> 0.885 |

Identifier, path, error, usage: unchanged in every row (identifier Recall@5 100% on both splits, train and holdout, both modes).

Per class today (unchanged, neural on / off): train identifier 100/100, path 100/100, error 100/100 (R@5), usage 100/100 with MRR 0.969; holdout error R@5 87.5 (one question, R@10 100), usage MRR 0.909 / 0.955.

Why accepted: 10 of the 56 concept questions move up with neural on (q038 3->1, q047 2->1, q050 2->1, q045 7->4 which enters the top 5, ...), 9 with neural off (q039 5->2, q051 3->1, h064 4->2, ...), one moves down one rank (q048, neural off, 2->3). No holdout number drops in either mode, overall, per class or Python-only. A single-class change cannot move two classes by 0.01, so it is accepted on the named-question rule (q045 fixed at Recall@5). The hash lane is weak noise at weight 0.5 (35% Recall@5 alone) and 0.1 turns it into a tie-breaker.

### Python-only reading

Python is harder, as expected: concept Recall@5 with neural off is 46% on `backend` against 71% on the TypeScript `editor` train questions. The change does little for Python on train (concept MRR 0.511 -> 0.517 on, 0.362 unchanged off; the gain comes from TypeScript) and does not hurt it: py2 holdout concept MRR 0.938 on, 0.750 -> 0.775 off, Recall@5 100%. py2 is 6 files and 20 questions, so one question there is 5 points: do not read decimals into it.

### Rejected candidates (real `query_index`, concept class unless noted)

| candidate | train | holdout | reason |
|---|---|---|---|
| hash 0 (sweep's proposal, neural off) | MRR +0.10 on and off, R@5 +2 q on | neural off R@5 69.2 -> 65.4, Python-only 100 -> 95 (all) / 100 -> 87.5 (concept), py2 h063 4 -> 8 | holdout drop. hash 0.05 does the same; 0.1 is the lowest value that does not. It would also save the hash lane (about 200 ms/query on 8.5k chunks): a judgment call if the lead accepts the one-question holdout drop. |
| neural-only concept (fts 0, hash 0; sweep proposal, neural on) | MRR 0.498 -> 0.627 | holdout MRR down, py2 0.938 -> 0.875, train R@10 93.3 -> 83.3 | breaks neural off completely (fts 0: R@5 60 -> 17 on train); a table must serve both modes |
| neural 2.5 / 3, or fts 1.5 / 1 at neural 2 | MRR +0.035, R@5 flat; Python train MRR 0.829 -> 0.856 | MRR 0.872 -> 0.911, R@10 98.5 -> 100 | concept R@10 on train 93.3 -> 83.3 and overall 97.8 -> 94.5: editor questions q038, q040, q041 fall out of the top 10 (ranks 3, 7, 7 to none). Neural above full text pushes the lexical-only hits out of the tail; this is the problem the editor's `keepTail` fixes. A tail step in `query_index` would make this raise net positive: recommended follow-up (not done, not my file). |
| neural 1.5 (the editor's concept) | R@5 76.7 -> 63.3, R@10 93.3 -> 70.0, MRR 0.498 -> 0.459 | R@5 96.2 -> 73.1, MRR 0.745 -> 0.654 | large loss; see the recommendation |
| identifier, path, error, usage, any lane | flat (ceiling) | holdout-only moves (usage symbol <= 1: one question +0.045 MRR; error fts 0.3: holdout flat) | no train signal; holdout is not used to choose |
| path/symbol/graph/ref in concept | flat | flat | no effect on any question |
| usage neural 0 and error neural 0.3 (the editor tuner's changes, checked on the server with its own numbers; fusion plus the final steps, which equals `query_index`; not re-run through the real `query_index`) | usage: train MRR 0.969 unchanged, neural off unchanged; holdout MRR 0.909 -> 0.955 (one question). error: no question moves at any neural weight from 0.3 to 3 on either split | the server did not show the editor's usage gain: its usage MRR is already 0.969 with neural on (the exact neural scan returns the call sites in a compatible order), so there is no train signal, and holdout is not used to choose. Not copied. Unverified beyond the fusion-level check: usage neural 0 may still be worth taking for the saved query embedding (the server embeds the query anyway for other classes, so the saving is small there). |

The sweep's earlier neural-off proposals (identifier path 2, concept path 3) no longer appear after worker FX's fixes: those classes are saturated.

Grid note: the sweep grid (0, 0.3, ...) jumps from 0.3 to 0; a finer scan of the hash lane (0.05 to 0.25) found the 0.1 value. 0.1 is not a grid value: the weights table keeps it with a comment.

### Unified or split table (server evidence)

Server concept with the editor's neural 1.5 (fts 2): train R@5 80.0 -> 63.3, R@10 93.3 -> 66.7, MRR 0.563 -> 0.472 (neural on); holdout R@5 96.2 -> 73.1, MRR 0.760 -> 0.654. Overall train R@5 93.4 -> 87.9, holdout 97.0 -> 87.9. Neural off is unaffected (neural weight unused). What matters is the neural:fts ratio, not the absolute weights: ratio 1 (server) is the balance, below it the lexical list drowns the neural one (-17 points R@5), above it the tail is lost (-10 points R@10).

Cheapest unification candidate: concept {fts 1.5, hash 0.1, neural 1.5} (ratio 1). Server numbers, real `query_index`: train neural on R@5 80.0, R@10 93.3, MRR 0.544 (against 0.563 for the table in use), holdout 96.2 / 96.2 / 0.751 (0.760), neural off holdout MRR 0.560 (0.566), py2 0.877 (0.885). So it costs the server at most 0.02 MRR and no recall, but only if it also holds on the editor: that is TE's number to give. Recommendation: **keep two tables for now** (editor concept neural 1.5 and server 2); unify to ratio 1 only if the editor evaluation of fts 1.5 / neural 1.5 (or fts 2 / neural 2 with `keepTail`) is not worse. The unified candidate is verified on the server only.

### Not verified

Neural-on holdout for `web` was embedded and scored (3,122 chunks, about 6 minutes); all numbers above include it. The final full unit-test run (`unittest discover -s tests -p "test_*.py"`, with the new table) passed: 542 tests, OK, 2 skipped (the heavy ones); the shared classifier fixture is part of it. Live `web`/`py2` were frozen on 17 Dec 2026 08:18 UTC; a rerun on the live repos will differ slightly.

## Weight tuning, editor (17 Dec 2026)

Worker TE. Scope: `LANE_WEIGHTS` in `teenva-agent/src/code-index/query-class.ts`, the editor sweep harness and tests. All numbers: frozen corpus for `editor`/`backend` (`.tmp/rag-baseline/corpus`), `web` and `py2` read live, `qwen3-embedding:4b`, full `queryAsync` with the final steps on (usage ordering, path pin, tail keep), limit 10, file-level scoring, tables grouped by the question's **label** class. Train = 91 questions, holdout = 66 (`web` 46, `py2` 20). Neural on and off are separate runs; the neural-on run was repeated for the old table (identical rank lists), the final table ran once in full (a second run was killed when the user asked to stop, so its determinism rests on the repeated old-table runs).

### What changed in the tooling
- `isFlatOverrides` (`query-class.ts`): `path` is both a class and a lane name, so a nested `{"path": {...}}` override was classed as flat and silently dropped. It is now decided by the value: a number under a lane name makes the table flat, an object makes it nested; both forms work (`TEENVA_CODER_LANE_WEIGHTS` is parsed nested-only and always worked; the explicit `laneWeights` argument was the broken path). Unit tests in `test/query-engine.test.ts` cover nested `path`, flat `path`, mixed, junk values and the env under explicit overrides.
- The sweep now matches production's final ordering: `store.ts` exports `applyOrderContext` (the pure half of `orderForQuery`, usage ordering and path pin) and `CodeIndexStore.orderingContext` (the index lookups), the sweep caches that context per question (cache version 2) and applies it after every fusion. Set `TEENVA_RETRIEVAL_SWEEP_ORDER=off` for the old fusion-only objective. Rerank, expansion, collapse and tail keep are still not in the sweep, which is why it overstates concept results by up to 0.07 MRR; every decision below was made on `queryAsync`.

### Final weights (old -> new)
| class | lane | old | new |
|---|---|---|---|
| usage | neural | 0.7 | **0** |
| error | neural | 1 | **0.3** |
| concept | symbol | 1 | **0.5** |
| identifier, path | all | unchanged | unchanged |

### Before -> after, full pipeline (R@1 / R@5 / R@10 / MRR, percent and 0-1)
Neural on:

| class | split | n | before | after |
|---|---|---|---|---|
| identifier | train / holdout | 19 / 12 | 100 / 100 / 100 / 1.000 | same |
| path | train / holdout | 11 / 10 | 100 / 100 / 100 / 1.000 | same |
| error | train | 16 | 87.5 / 100 / 100 / 0.917 | 100 / 100 / 100 / **1.000** |
| error | holdout | 13 | 76.9 / 76.9 / 92.3 / 0.795 | 76.9 / **84.6** / 92.3 / 0.801 |
| usage | train | 16 | 56.2 / 100 / 100 / 0.771 | 93.8 / 100 / 100 / **0.969** |
| usage | holdout | 11 | 81.8 / 100 / 100 / 0.909 | 90.9 / 100 / 100 / **0.955** |
| concept | train / holdout | 29 / 20 | 37.9 / 82.8 / 93.1 / 0.563 and 35.0 / 75.0 / 80.0 / 0.495 | same |
| ALL | train | 91 | 70.3 / 94.5 / 97.8 / 0.806 | 79.1 / 94.5 / 97.8 / **0.855** |
| ALL | holdout | 66 | 72.7 / 87.9 / 92.4 / 0.791 | 74.2 / **89.4** / 92.4 / 0.800 |

Holdout by repo, neural on: `web` 69.6 / 87.0 / 93.5 / 0.770 -> 71.7 / 89.1 / 93.5 / 0.782; `py2` 80.0 / 90.0 / 90.0 / 0.842 unchanged.

Neural off (the no-Ollama tier; usage and error neural weights are irrelevant there, only concept symbol moves):

| class | split | before | after |
|---|---|---|---|
| concept | train | 10.3 / 55.2 / 65.5 / 0.283 | 13.8 / 55.2 / 65.5 / 0.301 |
| concept | holdout | 30.0 / 40.0 / 45.0 / 0.338 | 35.0 / 40.0 / 45.0 / 0.371 |
| ALL | train | 70.3 / 85.7 / 89.0 / 0.766 | 71.4 / 85.7 / 89.0 / 0.772 |
| ALL | holdout | 74.2 / 80.3 / 81.8 / 0.766 | 75.8 / 80.3 / 81.8 / 0.777 |

Every other class is identical (identifier, path, error 1.000 on train, usage 0.969 / 0.955). `py2` neural off 80.0 -> 85.0 at R@1, MRR 0.838 -> 0.871. No number on either split, tier, class or repo went down.

### Evidence per decision
- **usage neural 0**: seven usage questions move from rank 2 or 3 to rank 1, none moves down (q020, q022, q024, q067, q068, q070 train; h028 holdout). Cause: fusion is two-stage RRF (lexical fusion, then neural at `[1, w]`); a call site that is also a neural hit at lexical rank 2 beats the lexical rank 1 for any neural weight above about 0.02, so the neural list reorders the call sites. Neural 0.3 recovers 0.042 of the 0.198 train MRR, 0.5 less. Usage MRR goal (above 0.9) is met on both splits (0.969 / 0.955). Neural 0 also saves the query embedding for usage queries.
- **error neural 0.3**: q035 and q078 rank 3 -> 1; holdout h023 "Error: Function has no transcribed input" rank 6 -> 4 (out of the top 5 into it). Neural 0 gives the same train result and rank 3 on h023, but removes the paraphrase safety net; 0.5 and 0.7 keep only part of the train gain (+0.052, +0.042).
- **concept symbol 0.5**: marginal. Neural off: train q044 rank 2 -> 1, holdout h061 "find rules whose wording is nearly identical to another rule" rank 3 -> 1; neural on: no question moves. Accepted only because it makes nothing worse in any of the four runs. This is two questions: read it as "no evidence against", not as a finding.
- **concept is otherwise a plateau.** An exhaustive two-lane grid at fusion level (every pair of lanes over 0, 0.3 ... 3, neural on and off at once) found only neural-off gains (symbol 0 with hash 0.3 or fts 3: fusion objective +0.07 train, +0.026 holdout), none with neural on. The rest of the concept gap is the candidate list, not the weights (the sweep's fusion-level concept MRR is 0.07 above the pipeline's).

### Rejected candidates
| candidate | why |
|---|---|
| sweep, neural off: concept symbol 0, fts 3, hash 0.3 | train MRR +0.059 but it is the same two-question effect as symbol 0.5 plus more movement; hash 0.2 / 0.3 cost holdout MRR 0.002 (one rank) and hash 0.1 cost train R@5 3.4 points |
| sweep, neural on: error neural 0 | same train result as 0.3, less safe |
| sweep, neural on: usage fts 1 -> 0 | greedy artefact: train R@5 100 -> 93.8; neural 0 is the real fix |
| sweep, neural on: concept fts 0.7, hash 1.5 | full pipeline: train R@5 -3.4, MRR -0.025, holdout MRR -0.004 |
| concept neural 1 | holdout R@5 -25 points (h033, h036 leave the top 5), train R@5 -3.4 |
| concept neural 2 / 3 | 2: nothing moves; 3: train MRR +0.017, holdout -0.008 |
| concept fts 1, hash 1.5 | holdout MRR -0.025 / -0.013 |
| identifier neural 0.3 or 0 | fixes h001 "acquireWakeLock" at fusion level only; after the rerank it is rank 1 either way, so the full pipeline does not change |
| path neural 0, concept path / ref / graph at 0 | nothing moves |

### The identifier holdout finding
The "91.7%" is **Recall@1 at fusion level, not Recall@5**. With neural on and the current weights, identifier holdout is R@1 91.7 (11 of 12), R@5 100, R@10 100 in the sweep, and 100 / 100 / 100 in the full pipeline. The one question is h001 `acquireWakeLock` (`web`): the symbol, full-text and ref lanes all put `wakeLock.ts` first, and the neural lane returns three chunks of `VoiceRecording.svelte` (which uses it); one of those chunks is also at full-text rank 2, and the second RRF stage (lexical rank, then neural at weight 0.7) lets it beat the lexical rank-1-only chunk. The local rerank then puts `wakeLock.ts` first again. So it is a fusion-stage ordering effect, not a ground-truth or extractor problem, and the label is right. Neural weight 0.3 fixes it at fusion level and changes nothing in production, so the identifier row is left alone. One more labelling note: h049 `jaccard` (py2) is labelled identifier but classified concept (a bare lowercase word is not a strong identifier); it ranks 1 in both tiers either way, so no action. Identifier R@5 stays 100% on train and holdout in all tiers.

### Unified vs split table (editor-side recommendation)
Keep the **tables split** for now, with the same structure. The editor's two changes are about neural quality on the editor side (int8 ANN, chunk-level lists) and its concept row was already different (neural 1.5 against the server's 2); the server's neural scan is exact and its usage MRR was already 0.969 with neural on, so nothing here says the server must drop usage neural. What should be shared is the rule: a lane at 0 in a class means the neural-off user already has that table, and any change must be checked in both tiers. If the backend sweep (worker TB) shows the same usage and error gains, unify those two rows (usage neural 0, error neural 0.3: they cost the neural-off tier nothing, which is the property a shared table needs); the concept row stays tier-specific (editor symbol 0.5 / neural 1.5; server per its own section).

### Left open (unverified)
- The final table was run once in full on the final code; the second repeat was stopped. The old table's repeated runs were identical, and the pipeline has no random component.
- Sweep-level numbers (not decision grade) are in `/tmp/tuneE-out-N0.json` and `/tmp/tuneE-out-N1.json`; they were not kept in the repo.
- Concept stays the weakest class (neural on R@5 82.8 / 75.0, neural off 55.2 / 40.0): the next step is the candidate list (tail and expansion), not weights.
