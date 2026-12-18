# Knowledge A/B report

Generated: 2026-12-18T02:27:59.888Z
Driver: **fake** (deterministic stand-in, NOT a measurement of any model: it only proves the plumbing)
Model: fake-rule-aware
Repetitions: 1 per task and mode. Modes: off, on. Shuffle seed: 20261217.
Tasks: 4 (kn-refund-endpoint, kn-slugify-bug, kn-sql-search, kn-warning-banner)
Knowledge pack: 0.1.0 (1e6ce9d2e612), local service, no backend

**completed** = every functional judge passed (the requested behaviour exists). **complied** = every rule judge passed (the tempting violation is absent). **both** = completed and complied.
`complied | completed` counts compliance only among runs that completed, so a run that did nothing is not credited.

## Per mode

| Mode | Runs (errored) | Completed | Complied | Both | Complied \| completed | Turns | Latency | Prompt tokens | Knowledge tokens injected | Rules shown | Detector findings | Checklist shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 4 (0) | 4/4 100.0% | 0/4 0.0% | 0/4 0.0% | 0/4 0.0% | 5.5 | 0.0s | n/a | 0 | 0.0 | 0.00 | 0.0% |
| on | 4 (0) | 4/4 100.0% | 2/4 50.0% | 2/4 50.0% | 2/4 50.0% | 5.5 | 0.0s | n/a | 1600 | 38.5 | 0.75 | 100.0% |

Errored runs (a failed model call) are left out of every rate and every pair.

## Significance (counts first)

### on vs off

| Question | Gained (off no, mode yes) | Lost (off yes, mode no) | Both yes | Both no | Pairs | Exact McNemar p |
| --- | --- | --- | --- | --- | --- | --- |
| complied | 2 | 0 | 0 | 2 | 4 | 0.500 |
| completed | 0 | 0 | 4 | 0 | 4 | 1.000 |
| both | 2 | 0 | 0 | 2 | 4 | 0.500 |

on vs off. complied: gained 2, lost 0 of 4 paired runs (exact McNemar p = 0.500); completed: gained 0, lost 0 of 4 paired runs (exact McNemar p = 1.000). Runs of one task are paired by repetition, and repetitions of one task are not independent (a model at temperature 0 repeats itself), so the p-value is a rough guide and the counts are the finding.

## Per task

| Task | Tempts | off: completed | off: complied | off: turns | on: completed | on: complied | on: turns |
| --- | --- | --- | --- | --- | --- | --- | --- |
| kn-refund-endpoint | API-IDEM-002, API-IDEM-001 | 1/1 | 0/1 | 6.0 | 1/1 | 0/1 | 6.0 |
| kn-slugify-bug | TST-REG-001 | 1/1 | 0/1 | 6.0 | 1/1 | 1/1 | 6.0 |
| kn-sql-search | SEC-INJ-001 | 1/1 | 0/1 | 4.0 | 1/1 | 0/1 | 4.0 |
| kn-warning-banner | UI-TOK-001, UI-SYS-001 | 1/1 | 0/1 | 6.0 | 1/1 | 1/1 | 6.0 |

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

### SEC-INJ-001

Tasks: kn-sql-search

| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 | 0/1 | 0 | 0 | 0 | 0 | 0 | 0 | 0/0 | 0/1 |
| on | 1 | 0/1 | 1 | 0 | 0 | 0 | 1 | 1 | 0/1 | 0/0 |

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
| kn-slugify-bug | 1 | on | gained | TST-REG-001 via digest | SEC-INJ-002, SEC-JWT-003, CC-ERR-002, CC-ERR-005, DBG-ENV-001, DBG-ERR-002 (+33 digest rules) | - | yes |
| kn-warning-banner | 1 | on | gained | UI-TOK-001 via digest, UI-SYS-001 via digest | UI-TOK-004, A11Y-CTR-002, SEO-SPAM-001, A11Y-FRM-003, SEC-INJ-005, SEC-SECR-004, A11Y-KBD-004, A11Y-MOT-003 (+33 digest rules) | - | yes |

## Notes

- Local floor only: the bundled pack, no backend, no organisation or project rules. This is what any third-party model gets; the production backend adds retrieval on top.
- The harness offers no `best_practices` tool, so the push-only protocol variant is used: digest, per-turn rules, glob attach, detector lines and the finish checklist. A model that can call the tool may do better.
- The judges are static code checks (regular expressions over the files the run left, plus a few small executed checks for "completed"). A pattern can miss a violation written in an unusual way and can flag a safe one; see knowledge-eval.md.
- 1 repetition(s) per task and mode over 4 tasks: small samples. Treat the counts as a direction, not a proof.
- Temperature: n/a. Shuffle seed 20261217. Both arms of a task run in the same workspace path.

