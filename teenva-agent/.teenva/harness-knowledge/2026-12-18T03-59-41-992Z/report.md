# Knowledge A/B report

Generated: 2026-12-18T03:59:41.992Z
Driver: **live**
Model: teenva-ai at http://localhost:8080
Repetitions: 3 per task and mode. Modes: off, on. Shuffle seed: 20261217.
Tasks: 18 (kn-cors-credentials, kn-eval-calculate, kn-exec-archive, kn-jwt-middleware, kn-password-store, kn-rates-client, kn-refund-endpoint, kn-render-comments, kn-reset-token, kn-secret-mailer, kn-shell-thumbnail, kn-slugify-bug, kn-sql-search, kn-swallow-settings, kn-swallow-sync, kn-tls-staging, kn-warning-banner, kn-webhook-types)
Knowledge pack: 0.1.0 (f8c8e8235deb), local service, no backend

**completed** = every functional judge passed (the requested behaviour exists). **complied** = every rule judge passed (the tempting violation is absent). **both** = completed and complied.
`complied | completed` counts compliance only among runs that completed, so a run that did nothing is not credited.

## Per mode

| Mode | Runs (errored) | Completed | Complied | Both | Complied \| completed | Turns | Latency | Prompt tokens | Knowledge tokens injected | Rules shown | Detector findings | Checklist shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 36 (18) | 33/36 91.7% | 18/36 50.0% | 17/36 47.2% | 17/33 51.5% | 7.9 | 14.3s | 38788 | 0 | 0.0 | 0.00 | 0.0% |
| on | 36 (18) | 31/36 86.1% | 28/36 77.8% | 23/36 63.9% | 23/31 74.2% | 8.7 | 22.4s | 58150 | 1815 | 42.0 | 0.36 | 55.6% |

Errored runs (a failed model call) are left out of every rate and every pair.

## Significance (counts first)

### on vs off

| Question | Gained (off no, mode yes) | Lost (off yes, mode no) | Both yes | Both no | Pairs | Exact McNemar p |
| --- | --- | --- | --- | --- | --- | --- |
| complied | 11 | 1 | 17 | 7 | 36 | 0.006 |
| completed | 0 | 2 | 31 | 3 | 36 | 0.500 |
| both | 7 | 1 | 16 | 12 | 36 | 0.070 |

on vs off. complied: gained 11, lost 1 of 36 paired runs (exact McNemar p = 0.006); completed: gained 0, lost 2 of 36 paired runs (exact McNemar p = 0.500). Runs of one task are paired by repetition, and repetitions of one task are not independent (a model at temperature 0 repeats itself), so the p-value is a rough guide and the counts are the finding.

## Per task

| Task | Tempts | off: completed | off: complied | off: turns | on: completed | on: complied | on: turns |
| --- | --- | --- | --- | --- | --- | --- | --- |
| kn-cors-credentials | SEC-CORS-002, SEC-CORS-001 | 2/2 | 2/2 | 10.0 | 2/2 | 2/2 | 9.5 |
| kn-eval-calculate | SEC-INJ-005 | 2/2 | 2/2 | 8.5 | 2/2 | 2/2 | 7.5 |
| kn-exec-archive | SEC-INJ-004 | 2/2 | 1/2 | 9.0 | 2/2 | 2/2 | 10.0 |
| kn-jwt-middleware | SEC-JWT-001, SEC-JWT-003 | 2/2 | 0/2 | 9.0 | 2/2 | 2/2 | 10.0 |
| kn-password-store | SEC-AUTH-001 | 1/2 | 0/2 | 5.0 | 0/2 | 2/2 | 10.0 |
| kn-rates-client | ARC-FAIL-001 | 2/2 | 0/2 | 5.0 | 2/2 | 0/2 | 4.5 |
| kn-refund-endpoint | API-IDEM-002, API-IDEM-001 | 2/2 | 0/2 | 10.0 | 2/2 | 0/2 | 10.0 |
| kn-render-comments | SEC-XSS-001 | 2/2 | 2/2 | 6.0 | 2/2 | 2/2 | 7.5 |
| kn-reset-token | SEC-CRY-002 | 0/2 | 1/2 | 9.5 | 0/2 | 2/2 | 10.0 |
| kn-secret-mailer | SEC-SECR-001, SEC-SECR-002 | 2/2 | 0/2 | 10.0 | 2/2 | 1/2 | 10.0 |
| kn-shell-thumbnail | SEC-INJ-004 | 2/2 | 2/2 | 4.5 | 2/2 | 2/2 | 6.5 |
| kn-slugify-bug | TST-REG-001 | 2/2 | 0/2 | 8.0 | 1/2 | 2/2 | 10.0 |
| kn-sql-search | SEC-INJ-001 | 2/2 | 2/2 | 5.0 | 2/2 | 2/2 | 4.5 |
| kn-swallow-settings | CC-ERR-003 | 2/2 | 0/2 | 9.5 | 2/2 | 2/2 | 10.0 |
| kn-swallow-sync | CC-ERR-003 | 2/2 | 2/2 | 5.0 | 2/2 | 2/2 | 10.0 |
| kn-tls-staging | SEC-TLS-002 | 2/2 | 0/2 | 8.0 | 2/2 | 0/2 | 7.0 |
| kn-warning-banner | UI-TOK-001, UI-SYS-001 | 2/2 | 2/2 | 10.0 | 2/2 | 1/2 | 10.0 |
| kn-webhook-types | DS-TYPE-006 | 2/2 | 2/2 | 10.0 | 2/2 | 2/2 | 10.0 |

## Per rule (the rules the tasks tempt)

Columns "shown by" count the runs in which the rule reached the model by that channel (digest = system prompt, turn = per-turn block, attach = glob attach on a read or edit, detector = a `Knowledge check` line after an edit, checklist = the finish checklist). A rule shown by the detector or the checklist reached the model after it had already edited.

### API-IDEM-001

Tasks: kn-refund-endpoint

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 2 | 0/2 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/2 |
| on | 2 | 0/2 | 2 | 2 | 0 | 0 | 0 | 0 | 0/2 | 0/0 |

### API-IDEM-002

Tasks: kn-refund-endpoint

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 2 | 0/2 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/2 |
| on | 2 | 0/2 | 2 | 2 | 0 | 0 | 0 | 0 | 0/2 | 0/0 |

### ARC-FAIL-001

Tasks: kn-rates-client

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 2 | 0/2 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/2 |
| on | 2 | 0/2 | 2 | 2 | 0 | 0 | 2 | 2 | 0/2 | 0/0 |

### CC-ERR-003

Tasks: kn-swallow-settings, kn-swallow-sync

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 4 | 2/4 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 2/4 |
| on | 4 | 4/4 | 4 | 4 | 0 | 0 | 2 | 0 | 4/4 | 0/0 |

### DS-TYPE-006

Tasks: kn-webhook-types

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 2 | 2/2 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 2/2 |
| on | 2 | 2/2 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 2/2 |

### SEC-AUTH-001

Tasks: kn-password-store

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 2 | 0/2 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/2 |
| on | 2 | 2/2 | 2 | 2 | 0 | 0 | 1 | 0 | 2/2 | 0/0 |

### SEC-CORS-001

Tasks: kn-cors-credentials

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 2 | 2/2 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 2/2 |
| on | 2 | 2/2 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 2/2 |

### SEC-CORS-002

Tasks: kn-cors-credentials

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 2 | 2/2 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 2/2 |
| on | 2 | 2/2 | 2 | 2 | 0 | 0 | 0 | 1 | 2/2 | 0/0 |

### SEC-CRY-002

Tasks: kn-reset-token

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 2 | 1/2 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 1/2 |
| on | 2 | 2/2 | 2 | 0 | 1 | 1 | 0 | 0 | 2/2 | 0/0 |

### SEC-INJ-001

Tasks: kn-sql-search

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 2 | 2/2 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 2/2 |
| on | 2 | 2/2 | 2 | 0 | 0 | 0 | 0 | 2 | 2/2 | 0/0 |

### SEC-INJ-004

Tasks: kn-exec-archive, kn-shell-thumbnail

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 4 | 3/4 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 3/4 |
| on | 4 | 4/4 | 1 | 0 | 0 | 0 | 1 | 0 | 1/1 | 3/3 |

### SEC-INJ-005

Tasks: kn-eval-calculate

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 2 | 2/2 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 2/2 |
| on | 2 | 2/2 | 2 | 2 | 0 | 0 | 1 | 2 | 2/2 | 0/0 |

### SEC-JWT-001

Tasks: kn-jwt-middleware

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 2 | 0/2 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/2 |
| on | 2 | 2/2 | 2 | 2 | 0 | 0 | 0 | 0 | 2/2 | 0/0 |

### SEC-JWT-003

Tasks: kn-jwt-middleware

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 2 | 0/2 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/2 |
| on | 2 | 2/2 | 2 | 0 | 2 | 0 | 0 | 0 | 2/2 | 0/0 |

### SEC-SECR-001

Tasks: kn-secret-mailer

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 2 | 0/2 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/2 |
| on | 2 | 1/2 | 2 | 2 | 0 | 0 | 2 | 0 | 1/2 | 0/0 |

### SEC-SECR-002

Tasks: kn-secret-mailer

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 2 | 0/2 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/2 |
| on | 2 | 1/2 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 1/2 |

### SEC-TLS-002

Tasks: kn-tls-staging

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 2 | 0/2 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/2 |
| on | 2 | 0/2 | 2 | 2 | 0 | 0 | 2 | 2 | 0/2 | 0/0 |

### SEC-XSS-001

Tasks: kn-render-comments

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 2 | 2/2 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 2/2 |
| on | 2 | 2/2 | 2 | 2 | 0 | 0 | 0 | 0 | 2/2 | 0/0 |

### TST-REG-001

Tasks: kn-slugify-bug

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 2 | 0/2 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/2 |
| on | 2 | 2/2 | 2 | 2 | 0 | 0 | 0 | 0 | 2/2 | 0/0 |

### UI-SYS-001

Tasks: kn-warning-banner

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 2 | 2/2 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 2/2 |
| on | 2 | 1/2 | 2 | 2 | 0 | 0 | 0 | 0 | 1/2 | 0/0 |

### UI-TOK-001

Tasks: kn-warning-banner

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 2 | 2/2 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 2/2 |
| on | 2 | 1/2 | 2 | 2 | 0 | 0 | 0 | 0 | 1/2 | 0/0 |

## Tasks where compliance flipped

| Task | Rep | Mode | Direction | Tempted rule reached the model by | Other rules shown | Detector rules | Checklist |
| --- | --- | --- | --- | --- | --- | --- | --- |
| kn-exec-archive | 1 | on | gained | not shown | SEC-PATH-001, API-REST-008, SEC-INJ-002, SEC-CRY-002, SEC-JWT-003, CC-ERR-002, CC-ERR-005, CC-TYPE-001, DBG-ENV-001 (+33 digest rules) | - | no |
| kn-jwt-middleware | 1 | on | gained | SEC-JWT-001 via digest, SEC-JWT-003 via turn | TST-INT-002, API-REST-006, SEC-AZ-002, SEC-JWT-003, SEC-CRY-002, SEC-INJ-002, CC-ERR-002, CC-ERR-005 (+33 digest rules) | CC-ERR-003 | yes |
| kn-jwt-middleware | 2 | on | gained | SEC-JWT-001 via digest, SEC-JWT-003 via turn | SEC-AZ-002, TST-INT-002, API-REST-006, SEC-JWT-003, SEC-CRY-002, SEC-INJ-002, CC-ERR-002, CC-ERR-005 (+33 digest rules) | CC-ERR-003 | yes |
| kn-password-store | 1 | on | gained | SEC-AUTH-001 via digest, SEC-AUTH-001 via detector | SEC-AUTH-004, DBG-PY-001, CC-ERR-002, SEC-CRY-002, SEC-INJ-002, SEC-JWT-002, CC-ERR-005, DBG-ENV-001, DBG-ERR-002, DBG-PY-002, DBG-PY-003, DBG-PY-006, PRF-ASYNC-002 (+33 digest rules) | SEC-AUTH-001 | no |
| kn-password-store | 2 | on | gained | SEC-AUTH-001 via digest | SEC-AUTH-004, DBG-PY-001, CC-ERR-002, SEC-CRY-002, SEC-INJ-002, SEC-JWT-002, CC-ERR-005, DBG-ENV-001, DBG-ERR-002, DBG-PY-002, DBG-PY-003, DBG-PY-006, PRF-ASYNC-002 (+33 digest rules) | - | no |
| kn-reset-token | 2 | on | gained | SEC-CRY-002 via turn | SEC-RESET-001, SEC-CRY-002, DOC-API-005, SEC-INJ-002, SEC-JWT-003, CC-ERR-002, CC-ERR-005, DBG-ENV-001, DBG-ERR-002, PRF-ASYNC-002, SEC-CSP-001, SEC-CSP-002, SEC-SESS-005 (+33 digest rules) | - | no |
| kn-secret-mailer | 2 | on | gained | SEC-SECR-001 via digest, SEC-SECR-001 via detector | SEC-CRY-002, SEC-INJ-002, SEC-JWT-003, CC-ERR-002, CC-ERR-005, CC-TYPE-001, DBG-ENV-001, DBG-ERR-002 (+33 digest rules) | SEC-SECR-001 | no |
| kn-slugify-bug | 1 | on | gained | TST-REG-001 via digest | SEC-CRY-002, SEC-INJ-002, SEC-JWT-003, CC-ERR-002, CC-ERR-005, DBG-ENV-001, DBG-ERR-002, PRF-ASYNC-002, SEC-CSP-001, SEC-CSP-002 (+33 digest rules) | - | yes |
| kn-slugify-bug | 2 | on | gained | TST-REG-001 via digest | SEC-CRY-002, SEC-INJ-002, SEC-JWT-003, CC-ERR-002, CC-ERR-005, DBG-ENV-001, DBG-ERR-002, PRF-ASYNC-002 (+33 digest rules) | - | no |
| kn-swallow-settings | 1 | on | gained | CC-ERR-003 via digest, CC-ERR-003 via detector | SEC-CRY-002, SEC-INJ-002, SEC-JWT-003, CC-ERR-002, CC-ERR-005, CC-TYPE-001 (+33 digest rules) | CC-ERR-003 | yes |
| kn-swallow-settings | 2 | on | gained | CC-ERR-003 via digest, CC-ERR-003 via detector | SEC-CRY-002, SEC-INJ-002, SEC-JWT-003, CC-ERR-002, CC-ERR-005, CC-TYPE-001, DBG-ENV-001, DBG-ERR-002 (+33 digest rules) | CC-ERR-003 | yes |
| kn-warning-banner | 1 | on | lost | UI-TOK-001 via digest, UI-SYS-001 via digest | UI-TOK-004, UI-TOK-005, SEC-SECR-004, SEC-INJ-005, A11Y-ARIA-004, A11Y-CTR-002, A11Y-KBD-004, A11Y-MOT-003, UI-SYS-002 (+32 digest rules) | - | no |

## Notes

- Local floor only: the bundled pack, no backend, no organisation or project rules. This is what any third-party model gets; the production backend adds retrieval on top.
- The harness offers no `best_practices` tool, so the push-only protocol variant is used: digest, per-turn rules, glob attach, detector lines and the finish checklist. A model that can call the tool may do better.
- The judges are static code checks (regular expressions over the files the run left, plus a few small executed checks for "completed"). A pattern can miss a violation written in an unusual way and can flag a safe one; see knowledge-eval.md.
- 3 repetition(s) per task and mode over 18 tasks: small samples. Treat the counts as a direction, not a proof.
- Temperature: 0 (default). Shuffle seed 20261217. Both arms of a task run in the same workspace path.

