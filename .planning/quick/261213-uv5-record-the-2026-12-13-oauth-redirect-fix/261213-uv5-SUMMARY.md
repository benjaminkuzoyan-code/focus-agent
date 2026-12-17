---
phase: 261213-uv5
plan: 01
subsystem: oauth
tags: [oauth, docs, runbook, google-auth]
requires: []
provides:
  - "OAUTH-RUNBOOK Acceptance record: Web client exact-redirect row passed (2026-12-13)"
  - "Corrected lib/google.js comment: every installed extension ID needs its redirect authorized"
affects: [docs/OAUTH-RUNBOOK.md, lib/google.js]
key-files:
  modified: [docs/OAUTH-RUNBOOK.md, lib/google.js]
key-decisions:
  - "Real Chrome ID row stays pending (partial evidence only; getRedirectURL()/runtime.id not read directly)"
status: complete
actuals:
  tokens: 2500
  tasks: 2
  commits: 2
plan_head_before: d1fcce765c44b78f3582970e64941ec90639e44d
plan_head_after: cb6a6cc531fff986c4e3b06a3fbfbc6e884189ea
commits: 2
completed: 2026-12-13
---

# Phase 261213-uv5 Plan 01: Record the 2026-12-13 OAuth redirect fix Summary

Runbook now records the Web client redirect fix as passed with sanitized evidence, and the `lib/google.js` comment no longer claims one redirect is enough (comment only, zero behavior change).

## Commits

| Task | Commit | Subject | Files |
| --- | --- | --- | --- |
| 1 (tracer) | e4c4007 | docs(oauth): record 2026-12-13 web client redirect fix | docs/OAUTH-RUNBOOK.md, lib/google.js |
| 2 | cb6a6cc | docs(oauth): note pending Chrome Extension client and partial ID evidence | docs/OAUTH-RUNBOOK.md |

## What changed

- `Separate Web client exact redirect confirmed by owner`: now `passed`, dated 2026-12-13, states no build SHA-256 applies (unpacked checkout), before/after facts, both older redirects kept, school admin block recorded as expected policy and not worked around.
- `Chrome Extension client Item ID confirmed by owner`: stays `pending`; names both existing Chrome Extension clients and their Item IDs, neither is the stable ID.
- `Real Chrome ID + exact redirect match prepared public values`: stays `pending`; records the Secure Preferences ID and that `getRedirectURL()` was not read directly.
- `lib/google.js`: comment above the Web client declaration rewritten; declaration line untouched.
- Public configuration table, section 1, all other rows and the AUTH-01/02/03 phase-level sentence are unchanged (runbook numstat vs 127237c is 3 added / 3 removed).

## Verification

`npm test` (full chain) exit 0, last line `ALL PASSED`, 0 failures. Run before editing, after Task 1 and after Task 2.

- security_tests.py: 89/89 passed
- test-panel-boundary: 38/38 passed
- test-background: 14/14 passed
- test-docops: passed (no N/N line; PASS lines only, 0 FAIL)
- test-google-auth: 59/59 passed (0 fail)
- test-oauth-package: 35/35 passed
- test-chat-history and test-coach-cache: all check-mark lines pass (131 check-mark lines, 0 cross lines)
- Whole log: 141 `PASS` lines, 0 `FAIL` lines

Final gate `git diff --stat` over the task range (parent of first `docs(oauth): ` commit, `.planning/` excluded):

```
 docs/OAUTH-RUNBOOK.md | 6 +++---
 lib/google.js         | 7 ++++++-
 2 files changed, 9 insertions(+), 4 deletions(-)
```

Gates also confirmed: first declaration-shaped match in `lib/google.js` is the real Web client ID; every changed line in `lib/google.js` is a `//` comment; no email, token, secret or callback-URL pattern in added lines.

## Deviations from Plan

None - plan executed exactly as written. Precondition (uu1 finished, its files clean, `npm test` exit 0) was met.

## Known Stubs

None.

## Threat Flags

None.

## Self-Check: PASSED

- docs/OAUTH-RUNBOOK.md and lib/google.js exist; commits e4c4007 and cb6a6cc are ancestors of HEAD.
- Measured commit count from the ledger: 2.
- No push, merge, Cloud Console change or other-file edit.
