# Agent harness scorecard

Generated: 2026-12-17T06:54:37.941Z
Driver: live

| Metric | Score |
| --- | --- |
| Pass rate | 2/7 (28.6%) |
| Multi-file rate | 0.0% |
| Refuse rate | 100.0% |
| Test pass rate | 0.0% |

| Task | Teenva | Cursor | Turns | Latency | Stop | Failure labels |
| --- | --- | --- | --- | --- | --- | --- |
| live-add-parameter | fail | unscored | 11 | 12748ms | finish | budget |
| live-fix-long-file | pass | unscored | 6 | 9607ms | finish | - |
| live-fix-sum-verified | fail | unscored | 12 | 10204ms | finish | budget |
| live-folder-in-workspace | pass | unscored | 6 | 5026ms | finish | - |
| live-off-by-one | fail | unscored | 10 | 13674ms | finish | budget |
| live-rename-export | fail | unscored | 16 | 24111ms | finish | budget, no_verification |
| live-small-fix-turns | fail | unscored | 11 | 11040ms | finish | budget, no_verification |

## Failure labels

| Label | Runs |
| --- | --- |
| budget | 5 |
| no_verification | 2 |

