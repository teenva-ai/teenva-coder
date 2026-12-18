# Agent harness scorecard

Generated: 2026-12-17T06:44:42.880Z
Driver: live

| Metric | Score |
| --- | --- |
| Pass rate | 2/7 (28.6%) |
| Multi-file rate | 0.0% |
| Refuse rate | 100.0% |
| Test pass rate | 0.0% |

| Task | Teenva | Cursor | Turns | Latency | Stop | Failure labels |
| --- | --- | --- | --- | --- | --- | --- |
| live-add-parameter | fail | unscored | 12 | 19649ms | finish | budget |
| live-fix-long-file | pass | unscored | 6 | 7694ms | finish | - |
| live-fix-sum-verified | fail | unscored | 20 | 17329ms | finish | budget, false_done |
| live-folder-in-workspace | pass | unscored | 19 | 18797ms | finish | - |
| live-off-by-one | fail | unscored | 10 | 12472ms | finish | budget |
| live-rename-export | fail | unscored | 30 | 31801ms | finish | budget |
| live-small-fix-turns | fail | unscored | 11 | 8986ms | finish | budget |

## Failure labels

| Label | Runs |
| --- | --- |
| budget | 5 |
| false_done | 1 |

