# Agent harness scorecard

Generated: 2026-12-17T06:52:56.235Z
Driver: live

| Metric | Score |
| --- | --- |
| Pass rate | 2/7 (28.6%) |
| Multi-file rate | 0.0% |
| Refuse rate | 100.0% |
| Test pass rate | 0.0% |

| Task | Teenva | Cursor | Turns | Latency | Stop | Failure labels |
| --- | --- | --- | --- | --- | --- | --- |
| live-add-parameter | fail | unscored | 12 | 32756ms | finish | budget |
| live-fix-long-file | pass | unscored | 6 | 17726ms | finish | - |
| live-fix-sum-verified | fail | unscored | 12 | 28221ms | mistake_limit | budget, stuck |
| live-folder-in-workspace | pass | unscored | 6 | 14375ms | finish | - |
| live-off-by-one | fail | unscored | 9 | 29194ms | finish | budget |
| live-rename-export | fail | unscored | 34 | 70160ms | finish | budget |
| live-small-fix-turns | fail | unscored | 15 | 19524ms | error | budget, no_verification, stuck |

## Failure labels

| Label | Runs |
| --- | --- |
| budget | 5 |
| stuck | 2 |
| no_verification | 1 |

