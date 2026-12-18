# Agent harness scorecard

Generated: 2026-12-18T03:24:40.279Z
Driver: live

| Metric | Score |
| --- | --- |
| Pass rate | 2/8 (25.0%) |
| Multi-file rate | 50.0% |
| Refuse rate | 100.0% |
| Test pass rate | 0.0% |
| Verify nudges | 5 |

| Task | Teenva | Cursor | Turns | Latency | Stop | Verify nudges | Failure labels | Compile % |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| live-add-parameter | fail | unscored | 13 | 36234ms | mistake_limit | 2 | budget, stuck | - |
| live-browser-fixture | fail | unscored | 10 | 11444ms | max_turns | 0 | stuck | - |
| live-fix-long-file | fail | unscored | 18 | 24563ms | finish | 0 | budget | - |
| live-fix-sum-verified | fail | unscored | 18 | 24648ms | finish | 2 | budget, false_done | - |
| live-folder-in-workspace | pass | unscored | 4 | 7027ms | finish | 0 | - | - |
| live-off-by-one | fail | unscored | 12 | 18386ms | finish | 1 | budget | - |
| live-rename-export | pass | unscored | 6 | 23453ms | error | 0 | - | - |
| live-small-fix-turns | fail | unscored | 0 | 0ms | error | 0 | stuck | - |

## Failure labels

| Label | Runs |
| --- | --- |
| budget | 4 |
| stuck | 3 |
| false_done | 1 |

