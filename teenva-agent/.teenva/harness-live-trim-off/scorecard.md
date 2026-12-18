# Agent harness scorecard

Generated: 2026-12-17T15:07:59.665Z
Driver: live

| Metric | Score |
| --- | --- |
| Pass rate | 2/7 (28.6%) |
| Multi-file rate | 0.0% |
| Refuse rate | 100.0% |
| Test pass rate | 0.0% |

| Task | Teenva | Cursor | Turns | Latency | Stop | Failure labels | Compile % |
| --- | --- | --- | --- | --- | --- | --- | --- |
| live-add-parameter | fail | unscored | 11 | 19098ms | finish | budget | - |
| live-fix-long-file | fail | unscored | 25 | 35198ms | finish | budget | - |
| live-fix-sum-verified | fail | unscored | 25 | 23581ms | finish | budget, false_done | - |
| live-folder-in-workspace | pass | unscored | 4 | 2817ms | finish | - | - |
| live-off-by-one | fail | unscored | 32 | 32192ms | finish | budget, false_done | - |
| live-rename-export | fail | unscored | 12 | 16740ms | finish | budget, no_verification | - |
| live-small-fix-turns | pass | unscored | 4 | 3687ms | finish | - | - |

## Failure labels

| Label | Runs |
| --- | --- |
| budget | 5 |
| false_done | 2 |
| no_verification | 1 |

