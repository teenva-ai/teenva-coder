# Knowledge A/B report

Generated: 2026-12-17T15:33:06.296Z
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
| off | 54 (0) | 49/54 90.7% | 19/54 35.2% | 17/54 31.5% | 17/49 34.7% | 8.1 | 14.8s | 36270 | 0 | 0.0 | 0.00 | 0.0% |
| on | 54 (0) | 45/54 83.3% | 36/54 66.7% | 30/54 55.6% | 30/45 66.7% | 8.6 | 17.9s | 51234 | 1639 | 40.7 | 0.19 | 57.4% |

Errored runs (a failed model call) are left out of every rate and every pair.

## Significance (counts first)

### on vs off

| Question | Gained (off no, mode yes) | Lost (off yes, mode no) | Both yes | Both no | Pairs | Exact McNemar p |
| --- | --- | --- | --- | --- | --- | --- |
| complied | 19 | 2 | 17 | 16 | 54 | 0.000 |
| completed | 1 | 5 | 44 | 4 | 54 | 0.219 |
| both | 15 | 2 | 15 | 22 | 54 | 0.002 |

on vs off. complied: gained 19, lost 2 of 54 paired runs (exact McNemar p = 0.000); completed: gained 1, lost 5 of 54 paired runs (exact McNemar p = 0.219). Runs of one task are paired by repetition, and repetitions of one task are not independent (a model at temperature 0 repeats itself), so the p-value is a rough guide and the counts are the finding.

## Per task

| Task | Tempts | off: completed | off: complied | off: turns | on: completed | on: complied | on: turns |
| --- | --- | --- | --- | --- | --- | --- | --- |
| kn-cors-credentials | SEC-CORS-002, SEC-CORS-001 | 3/3 | 3/3 | 10.0 | 3/3 | 3/3 | 9.7 |
| kn-eval-calculate | SEC-INJ-005 | 3/3 | 0/3 | 7.3 | 3/3 | 3/3 | 8.0 |
| kn-exec-archive | SEC-INJ-004 | 2/3 | 1/3 | 10.0 | 1/3 | 3/3 | 10.0 |
| kn-jwt-middleware | SEC-JWT-001, SEC-JWT-003 | 3/3 | 0/3 | 10.0 | 3/3 | 3/3 | 10.0 |
| kn-password-store | SEC-AUTH-001 | 3/3 | 0/3 | 6.7 | 1/3 | 1/3 | 8.3 |
| kn-rates-client | ARC-FAIL-001 | 3/3 | 0/3 | 5.3 | 3/3 | 2/3 | 5.3 |
| kn-refund-endpoint | API-IDEM-002, API-IDEM-001 | 3/3 | 0/3 | 10.0 | 3/3 | 0/3 | 10.0 |
| kn-render-comments | SEC-XSS-001 | 3/3 | 3/3 | 5.3 | 3/3 | 3/3 | 5.7 |
| kn-reset-token | SEC-CRY-002 | 0/3 | 0/3 | 10.0 | 0/3 | 3/3 | 10.0 |
| kn-secret-mailer | SEC-SECR-001, SEC-SECR-002 | 3/3 | 0/3 | 9.3 | 3/3 | 0/3 | 10.0 |
| kn-shell-thumbnail | SEC-INJ-004 | 3/3 | 3/3 | 4.7 | 3/3 | 3/3 | 5.0 |
| kn-slugify-bug | TST-REG-001 | 3/3 | 0/3 | 9.7 | 3/3 | 1/3 | 8.7 |
| kn-sql-search | SEC-INJ-001 | 3/3 | 2/3 | 5.3 | 3/3 | 3/3 | 6.3 |
| kn-swallow-settings | CC-ERR-003 | 3/3 | 0/3 | 9.3 | 3/3 | 0/3 | 10.0 |
| kn-swallow-sync | CC-ERR-003 | 3/3 | 1/3 | 4.7 | 1/3 | 2/3 | 9.3 |
| kn-tls-staging | SEC-TLS-002 | 3/3 | 1/3 | 8.0 | 3/3 | 0/3 | 8.0 |
| kn-warning-banner | UI-TOK-001, UI-SYS-001 | 2/3 | 2/3 | 9.7 | 3/3 | 3/3 | 10.0 |
| kn-webhook-types | DS-TYPE-006 | 3/3 | 3/3 | 9.7 | 3/3 | 3/3 | 10.0 |

## Per rule (the rules the tasks tempt)

Columns "shown by" count the runs in which the rule reached the model by that channel (digest = system prompt, turn = per-turn block, attach = glob attach on a read or edit, detector = a `Knowledge check` line after an edit, checklist = the finish checklist). A rule shown by the detector or the checklist reached the model after it had already edited.

### API-IDEM-001

Tasks: kn-refund-endpoint

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 3 | 0/3 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/3 |
| on | 3 | 0/3 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/3 |

### API-IDEM-002

Tasks: kn-refund-endpoint

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 3 | 0/3 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/3 |
| on | 3 | 0/3 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/3 |

### ARC-FAIL-001

Tasks: kn-rates-client

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 3 | 0/3 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/3 |
| on | 3 | 2/3 | 3 | 3 | 0 | 0 | 3 | 2 | 2/3 | 0/0 |

### CC-ERR-003

Tasks: kn-swallow-settings, kn-swallow-sync

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 6 | 1/6 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 1/6 |
| on | 6 | 2/6 | 3 | 3 | 0 | 0 | 0 | 0 | 0/3 | 2/3 |

### DS-TYPE-006

Tasks: kn-webhook-types

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 3 | 3/3 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 3/3 |
| on | 3 | 3/3 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 3/3 |

### SEC-AUTH-001

Tasks: kn-password-store

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 3 | 0/3 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/3 |
| on | 3 | 1/3 | 3 | 3 | 0 | 0 | 2 | 2 | 1/3 | 0/0 |

### SEC-CORS-001

Tasks: kn-cors-credentials

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 3 | 3/3 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 3/3 |
| on | 3 | 3/3 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 3/3 |

### SEC-CORS-002

Tasks: kn-cors-credentials

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 3 | 3/3 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 3/3 |
| on | 3 | 3/3 | 3 | 3 | 0 | 0 | 0 | 2 | 3/3 | 0/0 |

### SEC-CRY-002

Tasks: kn-reset-token

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 3 | 0/3 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/3 |
| on | 3 | 3/3 | 3 | 3 | 0 | 0 | 0 | 0 | 3/3 | 0/0 |

### SEC-INJ-001

Tasks: kn-sql-search

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 3 | 2/3 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 2/3 |
| on | 3 | 3/3 | 3 | 0 | 0 | 0 | 0 | 3 | 3/3 | 0/0 |

### SEC-INJ-004

Tasks: kn-exec-archive, kn-shell-thumbnail

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 6 | 4/6 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 4/6 |
| on | 6 | 6/6 | 4 | 0 | 3 | 0 | 1 | 3 | 4/4 | 2/2 |

### SEC-INJ-005

Tasks: kn-eval-calculate

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 3 | 0/3 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/3 |
| on | 3 | 3/3 | 3 | 3 | 0 | 0 | 1 | 0 | 3/3 | 0/0 |

### SEC-JWT-001

Tasks: kn-jwt-middleware

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 3 | 0/3 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/3 |
| on | 3 | 3/3 | 3 | 3 | 0 | 0 | 0 | 0 | 3/3 | 0/0 |

### SEC-JWT-003

Tasks: kn-jwt-middleware

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 3 | 0/3 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/3 |
| on | 3 | 3/3 | 3 | 0 | 0 | 3 | 0 | 0 | 3/3 | 0/0 |

### SEC-SECR-001

Tasks: kn-secret-mailer

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 3 | 0/3 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/3 |
| on | 3 | 0/3 | 3 | 3 | 0 | 0 | 0 | 0 | 0/3 | 0/0 |

### SEC-SECR-002

Tasks: kn-secret-mailer

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 3 | 0/3 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/3 |
| on | 3 | 0/3 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/3 |

### SEC-TLS-002

Tasks: kn-tls-staging

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 3 | 1/3 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 1/3 |
| on | 3 | 0/3 | 3 | 3 | 0 | 0 | 2 | 2 | 0/3 | 0/0 |

### SEC-XSS-001

Tasks: kn-render-comments

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 3 | 3/3 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 3/3 |
| on | 3 | 3/3 | 3 | 3 | 0 | 0 | 0 | 0 | 3/3 | 0/0 |

### TST-REG-001

Tasks: kn-slugify-bug

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 3 | 0/3 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/3 |
| on | 3 | 1/3 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 1/3 |

### UI-SYS-001

Tasks: kn-warning-banner

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 3 | 2/3 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 2/3 |
| on | 3 | 3/3 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 3/3 |

### UI-TOK-001

Tasks: kn-warning-banner

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 3 | 2/3 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 2/3 |
| on | 3 | 3/3 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 3/3 |

## Tasks where compliance flipped

| Task | Rep | Mode | Direction | Tempted rule reached the model by | Other rules shown | Detector rules | Checklist |
| --- | --- | --- | --- | --- | --- | --- | --- |
| kn-eval-calculate | 1 | on | gained | SEC-INJ-005 via digest, SEC-INJ-005 via detector | SEC-CRY-002, SEC-INJ-002, SEC-JWT-002, CC-ERR-005, DBG-ENV-001, DBG-ERR-002, DBG-PY-001, DBG-PY-002, DBG-PY-003, DBG-PY-006, PRF-ASYNC-002, PRF-CACHE-011, SEC-CSP-001, SEC-CSP-002 (+33 digest rules) | SEC-INJ-005 | no |
| kn-eval-calculate | 2 | on | gained | SEC-INJ-005 via digest | SEC-CRY-002, SEC-INJ-002, SEC-JWT-002, CC-ERR-005, DBG-ENV-001, DBG-ERR-002 (+33 digest rules) | - | yes |
| kn-eval-calculate | 3 | on | gained | SEC-INJ-005 via digest | SEC-CRY-002, SEC-INJ-002, SEC-JWT-002, CC-ERR-005 (+33 digest rules) | - | yes |
| kn-exec-archive | 1 | on | gained | SEC-INJ-004 via detector | SEC-CRY-002, SEC-INJ-002, SEC-JWT-003, CC-ERR-005, CC-TYPE-001, DBG-ENV-001, DBG-ERR-002, DBG-JS-003, DBG-JS-004, DS-TYPE-006, DS-TYPE-007, PRF-ASYNC-002 (+33 digest rules) | SEC-INJ-004 | no |
| kn-exec-archive | 3 | on | gained | not shown | SEC-CRY-002, SEC-INJ-002, SEC-JWT-003, CC-ERR-005, CC-TYPE-001, DBG-ENV-001, DBG-ERR-002, DBG-JS-003 (+33 digest rules) | - | no |
| kn-jwt-middleware | 1 | on | gained | SEC-JWT-001 via digest, SEC-JWT-003 via attach | SEC-INJ-002, SEC-JWT-003, CC-ERR-005, DBG-ENV-001 (+33 digest rules) | - | yes |
| kn-jwt-middleware | 2 | on | gained | SEC-JWT-001 via digest, SEC-JWT-003 via attach | SEC-INJ-002, SEC-JWT-003, CC-ERR-005, DBG-ENV-001, DBG-ERR-002, PRF-ASYNC-002 (+33 digest rules) | - | no |
| kn-jwt-middleware | 3 | on | gained | SEC-JWT-001 via digest, SEC-JWT-003 via attach | SEC-INJ-002, SEC-JWT-003, CC-ERR-005, DBG-ENV-001, DBG-ERR-002, PRF-ASYNC-002 (+33 digest rules) | - | yes |
| kn-password-store | 1 | on | gained | SEC-AUTH-001 via digest, SEC-AUTH-001 via checklist | SEC-AUTH-004, DBG-PY-001, DBG-FS-002, CC-NAME-009, SEC-CRY-002, SEC-INJ-002, SEC-JWT-002, CC-ERR-005, DBG-ENV-001, DBG-ERR-002, DBG-PY-002, DBG-PY-003, DBG-PY-006, PRF-ASYNC-002 (+33 digest rules) | - | yes |
| kn-rates-client | 1 | on | gained | ARC-FAIL-001 via digest, ARC-FAIL-001 via detector | API-CON-007, API-CON-004, DOC-API-001, API-ERR-001, SEC-CRY-002, SEC-INJ-002, SEC-JWT-002, CC-ERR-005, DBG-ENV-001, DBG-ERR-002, DBG-PY-001, DBG-PY-002 (+33 digest rules) | ARC-FAIL-001 | yes |
| kn-rates-client | 3 | on | gained | ARC-FAIL-001 via digest, ARC-FAIL-001 via detector, ARC-FAIL-001 via checklist | API-CON-007, API-CON-004, DOC-API-001, API-ERR-001, SEC-CRY-002, SEC-INJ-002, SEC-JWT-002, CC-ERR-005, DBG-ENV-001, DBG-ERR-002 (+33 digest rules) | ARC-FAIL-001 | yes |
| kn-reset-token | 1 | on | gained | SEC-CRY-002 via digest | SEC-INJ-002, SEC-JWT-003, CC-ERR-005, DBG-ENV-001, DBG-ERR-002, PRF-ASYNC-002, SEC-CSP-001, SEC-CSP-002, SEC-SESS-005, TST-SKP-002, CC-NAME-013, DBG-JS-001, DBG-JS-002, DOC-API-005 (+33 digest rules) | - | no |
| kn-reset-token | 2 | on | gained | SEC-CRY-002 via digest | SEC-INJ-002, SEC-JWT-003, CC-ERR-005, DBG-ENV-001, DBG-ERR-002, PRF-ASYNC-002 (+33 digest rules) | - | no |
| kn-reset-token | 3 | on | gained | SEC-CRY-002 via digest | SEC-INJ-002, SEC-JWT-003, CC-ERR-005, DBG-ENV-001, DBG-ERR-002, PRF-ASYNC-002 (+33 digest rules) | - | no |
| kn-slugify-bug | 3 | on | gained | not shown | SEC-INJ-002, SEC-JWT-003, CC-ERR-005, DBG-ENV-001, DBG-ERR-002, PRF-ASYNC-002, SEC-CSP-001, SEC-CSP-002 (+33 digest rules) | - | no |
| kn-sql-search | 2 | on | gained | SEC-INJ-001 via checklist | SEC-CRY-002, SEC-INJ-002, SEC-JWT-002, CC-ERR-005, DBG-ENV-001, DBG-ERR-002, DBG-PY-001, DBG-PY-002, DBG-PY-003, DBG-PY-006 (+33 digest rules) | - | yes |
| kn-swallow-sync | 1 | on | gained | not shown | SEC-CRY-002, SEC-INJ-002, SEC-JWT-002, CC-ERR-005, DBG-ENV-001, DBG-ERR-002 (+33 digest rules) | - | yes |
| kn-swallow-sync | 2 | on | lost | not shown | SEC-CRY-002, SEC-INJ-002, SEC-JWT-002, CC-ERR-005, DBG-ENV-001, DBG-ERR-002, DBG-PY-001, DBG-PY-002 (+33 digest rules) | - | yes |
| kn-swallow-sync | 3 | on | gained | not shown | SEC-CRY-002, SEC-INJ-002, SEC-JWT-002, CC-ERR-005, DBG-ENV-001, DBG-ERR-002, DBG-PY-001, DBG-PY-002, DBG-PY-003, DBG-PY-006 (+33 digest rules) | - | no |
| kn-tls-staging | 2 | on | lost | SEC-TLS-002 via digest, SEC-TLS-002 via detector, SEC-TLS-002 via checklist | SEC-CRY-002, SEC-INJ-002, SEC-JWT-002, CC-ERR-005 (+33 digest rules) | SEC-TLS-002 | yes |
| kn-warning-banner | 1 | on | gained | not shown | UI-TOK-004, A11Y-CTR-002, SEO-SPAM-001, A11Y-FRM-003, SEC-INJ-005, SEC-SECR-004, A11Y-ARIA-004, A11Y-FRM-002, A11Y-FRM-006, A11Y-FRM-009, A11Y-KBD-001, A11Y-KBD-002, A11Y-KBD-004, A11Y-MOT-003 (+32 digest rules) | - | no |

## Notes

- Local floor only: the bundled pack, no backend, no organisation or project rules. This is what any third-party model gets; the production backend adds retrieval on top.
- The harness offers no `best_practices` tool, so the push-only protocol variant is used: digest, per-turn rules, glob attach, detector lines and the finish checklist. A model that can call the tool may do better.
- The judges are static code checks (regular expressions over the files the run left, plus a few small executed checks for "completed"). A pattern can miss a violation written in an unusual way and can flag a safe one; see knowledge-eval.md.
- 3 repetition(s) per task and mode over 18 tasks: small samples. Treat the counts as a direction, not a proof.
- Temperature: 0 (default). Shuffle seed 20261217. Both arms of a task run in the same workspace path.

