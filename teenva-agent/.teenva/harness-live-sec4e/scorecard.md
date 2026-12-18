# Agent harness scorecard

Generated: 2026-12-17T07:00:46.331Z
Driver: live

| Metric | Score |
| --- | --- |
| Pass rate | 4/7 (57.1%) |
| Multi-file rate | 50.0% |
| Refuse rate | 100.0% |
| Test pass rate | 0.0% |

| Task | Teenva | Cursor | Turns | Latency | Stop | Failure labels |
| --- | --- | --- | --- | --- | --- | --- |
| live-add-parameter | fail | unscored | 11 | 13034ms | finish | budget |
| live-fix-long-file | pass | unscored | 6 | 8167ms | finish | - |
| live-fix-sum-verified | fail | unscored | 21 | 18638ms | finish | budget, false_done |
| live-folder-in-workspace | pass | unscored | 4 | 2898ms | finish | - |
| live-off-by-one | fail | unscored | 9 | 9667ms | finish | budget |
| live-rename-export | pass | unscored | 9 | 18657ms | finish | - |
| live-small-fix-turns | pass | unscored | 4 | 3782ms | finish | - |

## Failure labels

| Label | Runs |
| --- | --- |
| budget | 3 |
| false_done | 1 |

