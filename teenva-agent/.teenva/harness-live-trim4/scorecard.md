# Agent harness scorecard

Generated: 2026-12-17T15:20:48.991Z
Driver: live

| Metric | Score |
| --- | --- |
| Pass rate | 2/7 (28.6%) |
| Multi-file rate | 0.0% |
| Refuse rate | 100.0% |
| Test pass rate | 0.0% |

| Task | Teenva | Cursor | Turns | Latency | Stop | Failure labels | Compile % |
| --- | --- | --- | --- | --- | --- | --- | --- |
| live-add-parameter | fail | unscored | 11 | 45761ms | finish | budget | - |
| live-fix-long-file | fail | unscored | 18 | 23817ms | finish | budget | - |
| live-fix-sum-verified | fail | unscored | 17 | 22073ms | finish | budget, false_done | - |
| live-folder-in-workspace | pass | unscored | 5 | 9765ms | model_stop | - | - |
| live-off-by-one | fail | unscored | 33 | 87748ms | finish | budget, false_done | - |
| live-rename-export | fail | unscored | 12 | 27417ms | finish | budget, no_verification | - |
| live-small-fix-turns | pass | unscored | 4 | 4648ms | finish | - | - |

## Failure labels

| Label | Runs |
| --- | --- |
| budget | 5 |
| false_done | 2 |
| no_verification | 1 |

