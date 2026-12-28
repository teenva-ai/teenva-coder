---
name: perf
description: Find and fix a performance problem with measurement before and after. Load when the user reports slowness, high latency, memory use, a slow query or page, or asks to optimise, speed up or profile code.
argument-hint: What is slow and how it is measured
---

# Performance work

No optimisation without a measurement. A change you did not measure is not an improvement.

## Procedure
1. Define the target: the operation, the metric (latency, throughput, memory) and the input size. If the user gave none, pick one and say it.
2. Measure first. Run one command that gives a number and record it:
   - Node/TS: `node --cpu-prof`, `--heap-prof`, `hyperfine`, `vitest bench`, `console.time` around the hot path.
   - Python: `python -m cProfile -s cumtime`, `pytest-benchmark`, `timeit`, `memory_profiler`.
   - Go: `go test -bench . -benchmem`, `pprof`. Rust: `cargo bench`, `perf`, `flamegraph`.
   - Java: JMH, async-profiler. C#: BenchmarkDotNet.
   - Web: browser Performance panel or Lighthouse. SQL: `EXPLAIN ANALYZE`. HTTP: `wrk`, `ab` or `k6`.
   Pick the one matching the repo's language (check the manifest). If you cannot run it, say so and give the exact command.
3. Find the hot spot from the profile or plan. Name the file and function. Do not guess.
4. Call `best_practices` with `topic: performance` for the fix. If it is unavailable, use the list below.
5. Change one thing. Re-run the same command on the same input. Report before and after numbers.
6. Keep the change only if the number improved and the tests pass. Otherwise revert it.

## Common wins (check in this order)
- N+1 queries: a query or request inside a loop; batch or join it.
- Missing index: a filter, join or sort column without one (`EXPLAIN` shows a full scan).
- Repeated work: compute once, cache with a clear key and invalidation rule.
- Batching: bulk insert, bulk fetch, debounce, pagination instead of loading everything.
- Allocations: copies in hot loops, building strings by repeated concatenation, large intermediate arrays; stream or reuse.
- Blocking I/O on a hot path; independent calls run in sequence that could run in parallel.

## Rules
- Do not claim a speed-up without numbers from your own run. Write "not measured" otherwise.
- No micro-optimisation (loop style, inlining, bit tricks) unless the profile points at it.
- Do not trade correctness or readability for an unmeasured gain.
- Output: target, before, change, after, risk (cache staleness, memory growth).
