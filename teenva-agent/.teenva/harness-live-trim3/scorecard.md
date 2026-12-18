# Agent harness scorecard

Generated: 2026-12-17T15:16:32.095Z
Driver: live

| Metric | Score |
| --- | --- |
| Pass rate | 2/7 (28.6%) |
| Multi-file rate | 0.0% |
| Refuse rate | 100.0% |
| Test pass rate | 0.0% |

| Task | Teenva | Cursor | Turns | Latency | Stop | Failure labels | Compile % |
| --- | --- | --- | --- | --- | --- | --- | --- |
| live-add-parameter | fail | unscored | 14 | 39895ms | finish | budget, false_done | - |
| live-fix-long-file | fail | unscored | 40 | 45943ms | max_turns | budget, stuck | - |
| live-fix-sum-verified | fail | unscored | 22 | 28570ms | finish | budget, false_done | - |
| live-folder-in-workspace | pass | unscored | 6 | 8471ms | finish | - | - |
| live-off-by-one | fail | unscored | 30 | 46591ms | finish | budget, false_done | - |
| live-rename-export | fail | unscored | 17 | 30011ms | finish | budget, no_verification | - |
| live-small-fix-turns | pass | unscored | 4 | 4984ms | finish | - | - |

## Failure labels

| Label | Runs |
| --- | --- |
| budget | 5 |
| false_done | 3 |
| stuck | 1 |
| no_verification | 1 |

