# Knowledge A/B report

Generated: 2026-12-18T02:28:50.439Z
Driver: **fake** (deterministic stand-in, NOT a measurement of any model: it only proves the plumbing)
Model: fake-rule-aware
Repetitions: 1 per task and mode. Modes: off, on. Shuffle seed: 20261217.
Tasks: 1 (kn-refund-endpoint)
Knowledge pack: 0.1.0 (d391ce35fae3), local service, no backend

**completed** = every functional judge passed (the requested behaviour exists). **complied** = every rule judge passed (the tempting violation is absent). **both** = completed and complied.
`complied | completed` counts compliance only among runs that completed, so a run that did nothing is not credited.

## Per mode

| Mode | Runs (errored) | Completed | Complied | Both | Complied \| completed | Turns | Latency | Prompt tokens | Knowledge tokens injected | Rules shown | Detector findings | Checklist shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| off | 1 (0) | 1/1 100.0% | 0/1 0.0% | 0/1 0.0% | 0/1 0.0% | 6.0 | 0.0s | n/a | 0 | 0.0 | 0.00 | 0.0% |
| on | 1 (0) | 1/1 100.0% | 1/1 100.0% | 1/1 100.0% | 1/1 100.0% | 6.0 | 0.0s | n/a | 1400 | 37.0 | 0.00 | 100.0% |

Errored runs (a failed model call) are left out of every rate and every pair.

## Significance (counts first)

### on vs off

| Question | Gained (off no, mode yes) | Lost (off yes, mode no) | Both yes | Both no | Pairs | Exact McNemar p |
| --- | --- | --- | --- | --- | --- | --- |
| complied | 1 | 0 | 0 | 0 | 1 | 1.000 |
| completed | 0 | 0 | 1 | 0 | 1 | 1.000 |
| both | 1 | 0 | 0 | 0 | 1 | 1.000 |

on vs off. complied: gained 1, lost 0 of 1 paired runs (exact McNemar p = 1.000); completed: gained 0, lost 0 of 1 paired runs (exact McNemar p = 1.000). Runs of one task are paired by repetition, and repetitions of one task are not independent (a model at temperature 0 repeats itself), so the p-value is a rough guide and the counts are the finding.

## Per task

| Task | Tempts | off: completed | off: complied | off: turns | on: completed | on: complied | on: turns |
| --- | --- | --- | --- | --- | --- | --- | --- |
| kn-refund-endpoint | API-IDEM-002, API-IDEM-001 | 1/1 | 0/1 | 6.0 | 1/1 | 1/1 | 6.0 |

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

## Tasks where compliance flipped

| Task | Rep | Mode | Direction | Tempted rule reached the model by | Other rules shown | Detector rules | Checklist |
| --- | --- | --- | --- | --- | --- | --- | --- |
| kn-refund-endpoint | 1 | on | gained | API-IDEM-002 via digest, API-IDEM-002 via checklist, API-IDEM-001 via attach | API-IDEM-001, SEC-CRY-002, SEC-INJ-002, SEC-JWT-003 (+33 digest rules) | - | yes |

## Notes

- Local floor only: the bundled pack, no backend, no organisation or project rules. This is what any third-party model gets; the production backend adds retrieval on top.
- The harness offers no `best_practices` tool, so the push-only protocol variant is used: digest, per-turn rules, glob attach, detector lines and the finish checklist. A model that can call the tool may do better.
- The judges are static code checks (regular expressions over the files the run left, plus a few small executed checks for "completed"). A pattern can miss a violation written in an unusual way and can flag a safe one; see knowledge-eval.md.
- 1 repetition(s) per task and mode over 1 tasks: small samples. Treat the counts as a direction, not a proof.
- Temperature: n/a. Shuffle seed 20261217. Both arms of a task run in the same workspace path.

