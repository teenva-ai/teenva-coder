---
name: security-review
description: Security review of code or a diff against the OWASP Top 10, producing a findings table with CWE and file:line. Load when the user asks for a security review or audit, checks for vulnerabilities, or asks whether code is safe to ship. Slash command /security-review.
argument-hint: Files, directory or diff to review
---

# Security review (OWASP Top 10)

Report only issues you can point to in the code. No generic advice. If a check does not apply, skip it.

## Procedure
1. Scope: the files or diff the user named; otherwise the files changed in the working tree. Read them. Use `repo_intel` with `kind: endpoints` to list routes and `kind: packages` to list dependencies, if available.
2. Apply the checks below. Trace user input from where it enters to where it is used.
3. Call `best_practices` with `topic: security` (or a rule id below) for the rule text and fix wording. The rule ids are authoritative. If the tool is unavailable, continue with the ids and checks below; they work offline.
4. Confirm each finding by reading the code around it. Drop it if a guard exists.

## Checks (id: category, CWE. Rules: ids in the Teenva knowledge base)
- SEC01: A01 Broken Access Control, CWE-862. Authorise access to each object, not just the endpoint. Rules: SEC-AZ-001, SEC-AZ-002, SEC-AZ-003.
- SEC02: A01 Broken Access Control, CWE-22. Confine file paths to a base directory. Rules: SEC-PATH-001.
- SEC03: A04 Cryptographic Failures, CWE-327. Use vetted cryptographic libraries and current algorithms. Rules: SEC-CRY-001, SEC-AUTH-001.
- SEC04: A04 Cryptographic Failures, CWE-319. Serve everything over HTTPS with TLS 1.2 or newer. Rules: SEC-TLS-001, SEC-TLS-002.
- SEC05: A05 Injection, CWE-89. Bind values in SQL, never format them in. Rules: SEC-INJ-001, SEC-INJ-002.
- SEC06: A05 Injection, CWE-78. Run programs with an argument list, not a shell string. Rules: SEC-INJ-004.
- SEC07: A05 Injection, CWE-79. Keep untrusted data out of raw HTML sinks. Rules: SEC-XSS-001, SEC-XSS-002.
- SEC08: A06 Insecure Design, CWE-770. Throttle credential endpoints before verifying credentials. Rules: SEC-RATE-001, SEC-RATE-002.
- SEC09: A02 Security Misconfiguration, CWE-942. Allow cross-origin access from an explicit list of origins. Rules: SEC-CORS-001, SEC-CORS-002, SEC-CFG-001.
- SEC10: A03 Software Supply Chain Failures, CWE-1104. Commit lockfiles and install from them in CI. Rules: SEC-SUP-001, SEC-SUP-002.
- SEC11: A07 Authentication Failures, CWE-798. Never hard-code secrets in source, tests or images. Rules: SEC-SECR-001, SEC-SECR-002.
- SEC12: A07 Authentication Failures, CWE-613. Issue a new session id on login and privilege change. Rules: SEC-SESS-002, SEC-SESS-003, SEC-SESS-004.
- SEC13: A08 Software or Data Integrity Failures, CWE-502. Do not deserialize untrusted data with object-instantiating formats. Rules: SEC-DESER-001, SEC-INJ-005.
- SEC14: A09 Security Logging and Alerting Failures, CWE-532. Keep credentials and tokens out of logs. Rules: SEC-LOG-001, SEC-LOG-002.
- SEC15: A01 Broken Access Control, CWE-918. Constrain server-side fetches of user-influenced URLs. Rules: SEC-SSRF-001.


## Output
Fixed table, highest severity first:

| Id | Severity | CWE | OWASP | Location (file:line) | Finding | Fix |
|----|----------|-----|-------|----------------------|---------|-----|

- Finding starts with the rule id in brackets, for example `[SEC-INJ-001]`, then the evidence in one sentence (the construct and what reaches it). Name the rule the code breaks; if a project convention differs from the rule, say so and follow the project.
- Fix is one concrete change.
- If nothing is found, write "No findings" and list the checks you ran.
- Never print a secret value; name the file and line only.
- Do not edit code during the review.
