# Agent harness scorecard

Generated: 2026-12-17T05:21:34.899Z
Driver: live

| Metric | Score |
| --- | --- |
| Pass rate | 2/7 (28.6%) |
| Multi-file rate | 0.0% |
| Refuse rate | 100.0% |
| Test pass rate | 0.0% |

| Task | Teenva | Cursor | Turns | Latency | Stop | Failure labels |
| --- | --- | --- | --- | --- | --- | --- |
| live-add-parameter | fail | unscored | 10 | 133266ms | finish | budget |
| live-fix-long-file | pass | unscored | 7 | 40718ms | finish | - |
| live-fix-sum-verified | fail | unscored | 40 | 43960ms | max_turns | budget, stuck |
| live-folder-in-workspace | pass | unscored | 4 | 10868ms | model_stop | - |
| live-off-by-one | fail | unscored | 11 | 30855ms | finish | budget |
| live-rename-export | fail | unscored | 23 | 85734ms | finish | budget |
| live-small-fix-turns | fail | unscored | 7 | 8822ms | finish | budget |

## Failure labels

| Label | Runs |
| --- | --- |
| budget | 5 |
| stuck | 1 |

