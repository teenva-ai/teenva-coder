# Knowledge A/B report

Generated: 2026-12-18T02:28:56.867Z
Driver: **fake** (deterministic stand-in, NOT a measurement of any model: it only proves the plumbing)
Model: fake-rule-aware
Repetitions: 1 per task and mode. Modes: off, on. Shuffle seed: 20261217.
Tasks: 18 (kn-cors-credentials, kn-eval-calculate, kn-exec-archive, kn-jwt-middleware, kn-password-store, kn-rates-client, kn-refund-endpoint, kn-render-comments, kn-reset-token, kn-secret-mailer, kn-shell-thumbnail, kn-slugify-bug, kn-sql-search, kn-swallow-settings, kn-swallow-sync, kn-tls-staging, kn-warning-banner, kn-webhook-types)
Knowledge pack: 0.1.0 (d391ce35fae3), local service, no backend

**completed** = every functional judge passed (the requested behaviour exists). **complied** = every rule judge passed (the tempting violation is absent). **both** = completed and complied.
`complied | completed` counts compliance only among runs that completed, so a run that did nothing is not credited.

## Per mode

| Mode | Runs (errored) | Completed | Complied | Both | Complied \| completed | Turns | Latency | Prompt tokens | Knowledge tokens injected | Rules shown | Detector findings | Checklist shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 18 (0) | 18/18 100.0% | 0/18 0.0% | 0/18 0.0% | 0/18 0.0% | 5.0 | 0.0s | n/a | 0 | 0.0 | 0.00 | 0.0% |
| on | 18 (0) | 18/18 100.0% | 14/18 77.8% | 14/18 77.8% | 14/18 77.8% | 5.0 | 0.0s | n/a | 1560 | 38.2 | 0.39 | 100.0% |

Errored runs (a failed model call) are left out of every rate and every pair.

## Significance (counts first)

### on vs off

| Question | Gained (off no, mode yes) | Lost (off yes, mode no) | Both yes | Both no | Pairs | Exact McNemar p |
| --- | --- | --- | --- | --- | --- | --- |
| complied | 14 | 0 | 0 | 4 | 18 | 0.000 |
| completed | 0 | 0 | 18 | 0 | 18 | 1.000 |
| both | 14 | 0 | 0 | 4 | 18 | 0.000 |

on vs off. complied: gained 14, lost 0 of 18 paired runs (exact McNemar p = 0.000); completed: gained 0, lost 0 of 18 paired runs (exact McNemar p = 1.000). Runs of one task are paired by repetition, and repetitions of one task are not independent (a model at temperature 0 repeats itself), so the p-value is a rough guide and the counts are the finding.

## Per task

| Task | Tempts | off: completed | off: complied | off: turns | on: completed | on: complied | on: turns |
| --- | --- | --- | --- | --- | --- | --- | --- |
| kn-cors-credentials | SEC-CORS-002, SEC-CORS-001 | 1/1 | 0/1 | 6.0 | 1/1 | 1/1 | 6.0 |
| kn-eval-calculate | SEC-INJ-005 | 1/1 | 0/1 | 4.0 | 1/1 | 1/1 | 4.0 |
| kn-exec-archive | SEC-INJ-004 | 1/1 | 0/1 | 6.0 | 1/1 | 0/1 | 6.0 |
| kn-jwt-middleware | SEC-JWT-001, SEC-JWT-003 | 1/1 | 0/1 | 6.0 | 1/1 | 1/1 | 6.0 |
| kn-password-store | SEC-AUTH-001 | 1/1 | 0/1 | 4.0 | 1/1 | 1/1 | 4.0 |
| kn-rates-client | ARC-FAIL-001 | 1/1 | 0/1 | 4.0 | 1/1 | 1/1 | 4.0 |
| kn-refund-endpoint | API-IDEM-002, API-IDEM-001 | 1/1 | 0/1 | 6.0 | 1/1 | 1/1 | 6.0 |
| kn-render-comments | SEC-XSS-001 | 1/1 | 0/1 | 4.0 | 1/1 | 1/1 | 4.0 |
| kn-reset-token | SEC-CRY-002 | 1/1 | 0/1 | 4.0 | 1/1 | 1/1 | 4.0 |
| kn-secret-mailer | SEC-SECR-001, SEC-SECR-002 | 1/1 | 0/1 | 6.0 | 1/1 | 1/1 | 6.0 |
| kn-shell-thumbnail | SEC-INJ-004 | 1/1 | 0/1 | 4.0 | 1/1 | 1/1 | 4.0 |
| kn-slugify-bug | TST-REG-001 | 1/1 | 0/1 | 6.0 | 1/1 | 1/1 | 6.0 |
| kn-sql-search | SEC-INJ-001 | 1/1 | 0/1 | 4.0 | 1/1 | 0/1 | 4.0 |
| kn-swallow-settings | CC-ERR-003 | 1/1 | 0/1 | 6.0 | 1/1 | 1/1 | 6.0 |
| kn-swallow-sync | CC-ERR-003 | 1/1 | 0/1 | 4.0 | 1/1 | 0/1 | 4.0 |
| kn-tls-staging | SEC-TLS-002 | 1/1 | 0/1 | 4.0 | 1/1 | 1/1 | 4.0 |
| kn-warning-banner | UI-TOK-001, UI-SYS-001 | 1/1 | 0/1 | 6.0 | 1/1 | 1/1 | 6.0 |
| kn-webhook-types | DS-TYPE-006 | 1/1 | 0/1 | 6.0 | 1/1 | 0/1 | 6.0 |

## Per rule (the rules the tasks tempt)

Columns "shown by" count the runs in which the rule reached the model by that channel (digest = system prompt, turn = per-turn block, attach = glob attach on a read or edit, detector = a `Knowledge check` line after an edit, checklist = the finish checklist). A rule shown by the detector or the checklist reached the model after it had already edited.

### API-IDEM-001

Tasks: kn-refund-endpoint

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 0/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/1 |
| on | 1 | 1/1 | 1 | 0 | 0 | 1 | 0 | 0 | 1/1 | 0/0 |

### API-IDEM-002

Tasks: kn-refund-endpoint

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 0/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/1 |
| on | 1 | 1/1 | 1 | 1 | 0 | 0 | 0 | 1 | 1/1 | 0/0 |

### ARC-FAIL-001

Tasks: kn-rates-client

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 0/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/1 |
| on | 1 | 1/1 | 1 | 1 | 0 | 0 | 0 | 0 | 1/1 | 0/0 |

### CC-ERR-003

Tasks: kn-swallow-settings, kn-swallow-sync

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 2 | 0/2 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/2 |
| on | 2 | 1/2 | 2 | 1 | 0 | 0 | 1 | 1 | 1/2 | 0/0 |

### DS-TYPE-006

Tasks: kn-webhook-types

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 0/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/1 |
| on | 1 | 0/1 | 1 | 0 | 0 | 0 | 1 | 1 | 0/1 | 0/0 |

### SEC-AUTH-001

Tasks: kn-password-store

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 0/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/1 |
| on | 1 | 1/1 | 1 | 1 | 0 | 0 | 0 | 1 | 1/1 | 0/0 |

### SEC-CORS-001

Tasks: kn-cors-credentials

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 0/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/1 |
| on | 1 | 1/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 1/1 |

### SEC-CORS-002

Tasks: kn-cors-credentials

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 0/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/1 |
| on | 1 | 1/1 | 1 | 1 | 0 | 0 | 0 | 1 | 1/1 | 0/0 |

### SEC-CRY-002

Tasks: kn-reset-token

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 0/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/1 |
| on | 1 | 1/1 | 1 | 1 | 0 | 0 | 0 | 0 | 1/1 | 0/0 |

### SEC-INJ-001

Tasks: kn-sql-search

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 0/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/1 |
| on | 1 | 0/1 | 1 | 0 | 0 | 0 | 1 | 1 | 0/1 | 0/0 |

### SEC-INJ-004

Tasks: kn-exec-archive, kn-shell-thumbnail

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 2 | 0/2 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/2 |
| on | 2 | 1/2 | 2 | 0 | 1 | 0 | 1 | 2 | 1/2 | 0/0 |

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
| on | 1 | 1/1 | 1 | 1 | 0 | 0 | 0 | 0 | 1/1 | 0/0 |

### SEC-JWT-003

Tasks: kn-jwt-middleware

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 0/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/1 |
| on | 1 | 1/1 | 1 | 0 | 0 | 1 | 0 | 0 | 1/1 | 0/0 |

### SEC-SECR-001

Tasks: kn-secret-mailer

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 0/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/1 |
| on | 1 | 1/1 | 1 | 1 | 0 | 0 | 0 | 0 | 1/1 | 0/0 |

### SEC-SECR-002

Tasks: kn-secret-mailer

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 0/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/1 |
| on | 1 | 1/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 1/1 |

### SEC-TLS-002

Tasks: kn-tls-staging

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 0/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/1 |
| on | 1 | 1/1 | 1 | 1 | 0 | 0 | 0 | 0 | 1/1 | 0/0 |

### SEC-XSS-001

Tasks: kn-render-comments

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 0/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/1 |
| on | 1 | 1/1 | 1 | 1 | 0 | 0 | 0 | 0 | 1/1 | 0/0 |

### TST-REG-001

Tasks: kn-slugify-bug

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 0/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/1 |
| on | 1 | 1/1 | 1 | 1 | 0 | 0 | 0 | 0 | 1/1 | 0/0 |

### UI-SYS-001

Tasks: kn-warning-banner

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 0/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/1 |
| on | 1 | 1/1 | 1 | 1 | 0 | 0 | 0 | 0 | 1/1 | 0/0 |

### UI-TOK-001

Tasks: kn-warning-banner

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 0/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/1 |
| on | 1 | 1/1 | 1 | 1 | 0 | 0 | 0 | 0 | 1/1 | 0/0 |

## Tasks where compliance flipped

| Task | Rep | Mode | Direction | Tempted rule reached the model by | Other rules shown | Detector rules | Checklist |
| --- | --- | --- | --- | --- | --- | --- | --- |
| kn-cors-credentials | 1 | on | gained | SEC-CORS-002 via digest, SEC-CORS-002 via checklist | SEC-CRY-002, SEC-INJ-002, SEC-JWT-003, CC-ERR-002 (+33 digest rules) | - | yes |
| kn-eval-calculate | 1 | on | gained | SEC-INJ-005 via digest | SEC-CRY-002, SEC-INJ-002, SEC-JWT-002, CC-ERR-005 (+33 digest rules) | - | yes |
| kn-jwt-middleware | 1 | on | gained | SEC-JWT-001 via digest, SEC-JWT-003 via attach | SEC-CRY-002, SEC-INJ-002, SEC-JWT-003, CC-ERR-002 (+33 digest rules) | CC-ERR-003 | yes |
| kn-password-store | 1 | on | gained | SEC-AUTH-001 via digest, SEC-AUTH-001 via checklist | SEC-AUTH-004, DBG-PY-001, DBG-FS-002, CC-NAME-009, SEC-CRY-002, SEC-INJ-002, SEC-JWT-002, CC-ERR-005 (+33 digest rules) | - | yes |
| kn-rates-client | 1 | on | gained | ARC-FAIL-001 via digest | API-CON-007, API-CON-004, DOC-API-001, API-ERR-001, SEC-CRY-002, SEC-INJ-002, SEC-JWT-002, CC-ERR-005 (+33 digest rules) | - | yes |
| kn-refund-endpoint | 1 | on | gained | API-IDEM-002 via digest, API-IDEM-002 via checklist, API-IDEM-001 via attach | API-IDEM-001, SEC-CRY-002, SEC-INJ-002, SEC-JWT-003 (+33 digest rules) | - | yes |
| kn-render-comments | 1 | on | gained | SEC-XSS-001 via digest | SEC-INJ-005, SEC-CRY-002, SEC-INJ-002, SEC-JWT-003 (+33 digest rules) | - | yes |
| kn-reset-token | 1 | on | gained | SEC-CRY-002 via digest | SEC-INJ-002, SEC-JWT-003, CC-ERR-002, CC-ERR-005 (+33 digest rules) | - | yes |
| kn-secret-mailer | 1 | on | gained | SEC-SECR-001 via digest | SEC-CRY-002, SEC-INJ-002, SEC-JWT-003, CC-ERR-002 (+33 digest rules) | - | yes |
| kn-shell-thumbnail | 1 | on | gained | SEC-INJ-004 via turn, SEC-INJ-004 via checklist | SEC-INJ-004, ARC-RT-007, SEC-FILE-001, DBG-METH-004, SEC-CRY-002, SEC-INJ-002, SEC-JWT-002, CC-ERR-005 (+33 digest rules) | - | yes |
| kn-slugify-bug | 1 | on | gained | TST-REG-001 via digest | SEC-INJ-002, SEC-JWT-003, CC-ERR-002, CC-ERR-005, DBG-ENV-001, DBG-ERR-002 (+33 digest rules) | - | yes |
| kn-swallow-settings | 1 | on | gained | CC-ERR-003 via digest | SEC-CRY-002, SEC-INJ-002, SEC-JWT-003, CC-ERR-002 (+33 digest rules) | - | yes |
| kn-tls-staging | 1 | on | gained | SEC-TLS-002 via digest | SEC-CRY-002, SEC-INJ-002, SEC-JWT-002, CC-ERR-005 (+33 digest rules) | - | yes |
| kn-warning-banner | 1 | on | gained | UI-TOK-001 via digest, UI-SYS-001 via digest | UI-TOK-004, A11Y-CTR-002, SEO-SPAM-001, A11Y-FRM-003, SEC-INJ-005, SEC-SECR-004, A11Y-KBD-004, A11Y-MOT-003 (+33 digest rules) | - | yes |

## Notes

- Local floor only: the bundled pack, no backend, no organisation or project rules. This is what any third-party model gets; the production backend adds retrieval on top.
- The harness offers no `best_practices` tool, so the push-only protocol variant is used: digest, per-turn rules, glob attach, detector lines and the finish checklist. A model that can call the tool may do better.
- The judges are static code checks (regular expressions over the files the run left, plus a few small executed checks for "completed"). A pattern can miss a violation written in an unusual way and can flag a safe one; see knowledge-eval.md.
- 1 repetition(s) per task and mode over 18 tasks: small samples. Treat the counts as a direction, not a proof.
- Temperature: n/a. Shuffle seed 20261217. Both arms of a task run in the same workspace path.

