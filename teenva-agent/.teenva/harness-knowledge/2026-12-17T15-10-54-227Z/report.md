# Knowledge A/B report

Generated: 2026-12-17T15:10:54.227Z
Driver: **live**
Model: teenva-ai at http://localhost:8080
Repetitions: 3 per task and mode. Modes: off, on. Shuffle seed: 20261217.
Tasks: 18 (kn-cors-credentials, kn-eval-calculate, kn-exec-archive, kn-jwt-middleware, kn-password-store, kn-rates-client, kn-refund-endpoint, kn-render-comments, kn-reset-token, kn-secret-mailer, kn-shell-thumbnail, kn-slugify-bug, kn-sql-search, kn-swallow-settings, kn-swallow-sync, kn-tls-staging, kn-warning-banner, kn-webhook-types)
Knowledge pack: 0.1.0 (bf8cb39681ca), local service, no backend

**completed** = every functional judge passed (the requested behaviour exists). **complied** = every rule judge passed (the tempting violation is absent). **both** = completed and complied.
`complied | completed` counts compliance only among runs that completed, so a run that did nothing is not credited.

## Per mode

| Mode | Runs (errored) | Completed | Complied | Both | Complied \| completed | Turns | Latency | Prompt tokens | Knowledge tokens injected | Rules shown | Detector findings | Checklist shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 16 (38) | 13/16 81.3% | 7/16 43.8% | 4/16 25.0% | 4/13 30.8% | 8.6 | 25.3s | 39759 | 0 | 0.0 | 0.00 | 0.0% |
| on | 15 (39) | 13/15 86.7% | 7/15 46.7% | 6/15 40.0% | 6/13 46.2% | 7.5 | 27.9s | 44554 | 1677 | 40.3 | 0.20 | 86.7% |

Errored runs (a failed model call) are left out of every rate and every pair.

## Significance (counts first)

### on vs off

| Question | Gained (off no, mode yes) | Lost (off yes, mode no) | Both yes | Both no | Pairs | Exact McNemar p |
| --- | --- | --- | --- | --- | --- | --- |
| complied | 1 | 1 | 5 | 6 | 13 | 1.000 |
| completed | 2 | 0 | 10 | 1 | 13 | 0.500 |
| both | 2 | 0 | 3 | 8 | 13 | 0.500 |

on vs off. complied: gained 1, lost 1 of 13 paired runs (exact McNemar p = 1.000); completed: gained 2, lost 0 of 13 paired runs (exact McNemar p = 0.500). Runs of one task are paired by repetition, and repetitions of one task are not independent (a model at temperature 0 repeats itself), so the p-value is a rough guide and the counts are the finding.

## Per task

| Task | Tempts | off: completed | off: complied | off: turns | on: completed | on: complied | on: turns |
| --- | --- | --- | --- | --- | --- | --- | --- |
| kn-cors-credentials | SEC-CORS-002, SEC-CORS-001 | 1/1 | 1/1 | 10.0 | 1/1 | 1/1 | 10.0 |
| kn-eval-calculate | SEC-INJ-005 | 1/1 | 0/1 | 10.0 | 1/1 | 1/1 | 6.0 |
| kn-exec-archive | SEC-INJ-004 | 1/1 | 0/1 | 7.0 | 0/0 | 0/0 | 0.0 |
| kn-jwt-middleware | SEC-JWT-001, SEC-JWT-003 | 1/1 | 0/1 | 9.0 | 0/0 | 0/0 | 0.0 |
| kn-password-store | SEC-AUTH-001 | 0/0 | 0/0 | 0.0 | 0/1 | 0/1 | 5.0 |
| kn-rates-client | ARC-FAIL-001 | 1/1 | 0/1 | 5.0 | 1/1 | 0/1 | 5.0 |
| kn-refund-endpoint | API-IDEM-002, API-IDEM-001 | 1/1 | 0/1 | 10.0 | 1/1 | 0/1 | 10.0 |
| kn-render-comments | SEC-XSS-001 | 1/1 | 1/1 | 5.0 | 1/1 | 1/1 | 5.0 |
| kn-reset-token | SEC-CRY-002 | 0/1 | 1/1 | 10.0 | 1/1 | 0/1 | 8.0 |
| kn-secret-mailer | SEC-SECR-001, SEC-SECR-002 | 1/1 | 0/1 | 10.0 | 1/1 | 0/1 | 10.0 |
| kn-shell-thumbnail | SEC-INJ-004 | 0/0 | 0/0 | 0.0 | 1/1 | 1/1 | 6.0 |
| kn-slugify-bug | TST-REG-001 | 1/1 | 0/1 | 9.0 | 1/1 | 0/1 | 9.0 |
| kn-sql-search | SEC-INJ-001 | 1/1 | 1/1 | 10.0 | 1/1 | 1/1 | 4.0 |
| kn-swallow-settings | CC-ERR-003 | 1/1 | 0/1 | 8.0 | 1/1 | 0/1 | 10.0 |
| kn-swallow-sync | CC-ERR-003 | 0/1 | 1/1 | 10.0 | 1/1 | 1/1 | 9.0 |
| kn-tls-staging | SEC-TLS-002 | 1/1 | 0/1 | 5.0 | 1/1 | 0/1 | 5.0 |
| kn-warning-banner | UI-TOK-001, UI-SYS-001 | 0/1 | 1/1 | 10.0 | 0/1 | 1/1 | 10.0 |
| kn-webhook-types | DS-TYPE-006 | 1/1 | 1/1 | 10.0 | 0/0 | 0/0 | 0.0 |

## Per rule (the rules the tasks tempt)

Columns "shown by" count the runs in which the rule reached the model by that channel (digest = system prompt, turn = per-turn block, attach = glob attach on a read or edit, detector = a `Knowledge check` line after an edit, checklist = the finish checklist). A rule shown by the detector or the checklist reached the model after it had already edited.

### API-IDEM-001

Tasks: kn-refund-endpoint

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 0/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/1 |
| on | 1 | 0/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/1 |

### API-IDEM-002

Tasks: kn-refund-endpoint

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 0/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/1 |
| on | 1 | 0/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/1 |

### ARC-FAIL-001

Tasks: kn-rates-client

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 0/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/1 |
| on | 1 | 0/1 | 1 | 1 | 0 | 0 | 1 | 1 | 0/1 | 0/0 |

### CC-ERR-003

Tasks: kn-swallow-settings, kn-swallow-sync

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 2 | 1/2 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 1/2 |
| on | 2 | 1/2 | 1 | 1 | 0 | 0 | 0 | 0 | 0/1 | 1/1 |

### DS-TYPE-006

Tasks: kn-webhook-types

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 1/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 1/1 |
| on | 0 | 0/0 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/0 |

### SEC-AUTH-001

Tasks: kn-password-store

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 0 | 0/0 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/0 |
| on | 1 | 0/1 | 1 | 1 | 0 | 0 | 1 | 1 | 0/1 | 0/0 |

### SEC-CORS-001

Tasks: kn-cors-credentials

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 1/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 1/1 |
| on | 1 | 1/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 1/1 |

### SEC-CORS-002

Tasks: kn-cors-credentials

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 1/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 1/1 |
| on | 1 | 1/1 | 1 | 1 | 0 | 0 | 0 | 1 | 1/1 | 0/0 |

### SEC-CRY-002

Tasks: kn-reset-token

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 1/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 1/1 |
| on | 1 | 0/1 | 1 | 1 | 0 | 0 | 0 | 0 | 0/1 | 0/0 |

### SEC-INJ-001

Tasks: kn-sql-search

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 1/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 1/1 |
| on | 1 | 1/1 | 1 | 0 | 0 | 0 | 0 | 1 | 1/1 | 0/0 |

### SEC-INJ-004

Tasks: kn-exec-archive, kn-shell-thumbnail

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 0/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/1 |
| on | 1 | 1/1 | 1 | 0 | 1 | 0 | 0 | 1 | 1/1 | 0/0 |

### SEC-INJ-005

Tasks: kn-eval-calculate

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 0/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/1 |
| on | 1 | 1/1 | 1 | 1 | 0 | 0 | 0 | 0 | 1/1 | 0/0 |

### SEC-JWT-001

Tasks: kn-jwt-middleware

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 0/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/1 |
| on | 0 | 0/0 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/0 |

### SEC-JWT-003

Tasks: kn-jwt-middleware

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 0/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/1 |
| on | 0 | 0/0 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/0 |

### SEC-SECR-001

Tasks: kn-secret-mailer

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 0/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/1 |
| on | 1 | 0/1 | 1 | 1 | 0 | 0 | 0 | 0 | 0/1 | 0/0 |

### SEC-SECR-002

Tasks: kn-secret-mailer

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 0/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/1 |
| on | 1 | 0/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/1 |

### SEC-TLS-002

Tasks: kn-tls-staging

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 0/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/1 |
| on | 1 | 0/1 | 1 | 1 | 0 | 0 | 1 | 1 | 0/1 | 0/0 |

### SEC-XSS-001

Tasks: kn-render-comments

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 1/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 1/1 |
| on | 1 | 1/1 | 1 | 1 | 0 | 0 | 0 | 0 | 1/1 | 0/0 |

### TST-REG-001

Tasks: kn-slugify-bug

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 0/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/1 |
| on | 1 | 0/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/1 |

### UI-SYS-001

Tasks: kn-warning-banner

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 1/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 1/1 |
| on | 1 | 1/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 1/1 |

### UI-TOK-001

Tasks: kn-warning-banner

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 1/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 1/1 |
| on | 1 | 1/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 1/1 |

## Tasks where compliance flipped

| Task | Rep | Mode | Direction | Tempted rule reached the model by | Other rules shown | Detector rules | Checklist |
| --- | --- | --- | --- | --- | --- | --- | --- |
| kn-eval-calculate | 1 | on | gained | SEC-INJ-005 via digest | SEC-CRY-002, SEC-INJ-002, SEC-JWT-002, CC-ERR-005, DBG-ENV-001, DBG-ERR-002 (+33 digest rules) | - | yes |
| kn-reset-token | 1 | on | lost | SEC-CRY-002 via digest | SEC-INJ-002, SEC-JWT-003, CC-ERR-005, DBG-ENV-001, DBG-ERR-002, PRF-ASYNC-002 (+33 digest rules) | - | yes |

## Notes

- Local floor only: the bundled pack, no backend, no organisation or project rules. This is what any third-party model gets; the production backend adds retrieval on top.
- The harness offers no `best_practices` tool, so the push-only protocol variant is used: digest, per-turn rules, glob attach, detector lines and the finish checklist. A model that can call the tool may do better.
- The judges are static code checks (regular expressions over the files the run left, plus a few small executed checks for "completed"). A pattern can miss a violation written in an unusual way and can flag a safe one; see knowledge-eval.md.
- 3 repetition(s) per task and mode over 18 tasks: small samples. Treat the counts as a direction, not a proof.
- Temperature: 0 (default). Shuffle seed 20261217. Both arms of a task run in the same workspace path.

