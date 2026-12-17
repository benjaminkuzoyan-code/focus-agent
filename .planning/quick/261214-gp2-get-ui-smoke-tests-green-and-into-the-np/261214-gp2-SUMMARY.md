---
phase: quick-261214-gp2
plan: 01
subsystem: testing
tags: [smoke, jsdom, sidepanel, clock, paper-mode]
key-files:
  modified:
    - scripts/smoke-panel.js
    - sidepanel/panel.js
    - package.json
decisions:
  - "Six stale smoke checks updated to match intentional product behavior; one real bug fixed test-first"
  - "npm run smoke is now the last step of npm test"
metrics:
  duration: ~15m
  completed: 2026-12-14
status: complete
commits: 4
plan_head_before: 2295d09649bf00a4bb6d5a9904a8e65c70dfc51b
plan_head_after: bf5c03e7c03fad999946c2460252a90018cf705e
actuals:
  tasks: 3
  commits: 4
---

# Quick 261214-gp2: UI smoke tests green and in npm test

One-line product fix (clock redraws when only the session mode changes), six stale smoke checks brought up to date, and `npm run smoke` wired in as the last step of `npm test`.

## Commits

- 8087e2b test(smoke): paper-mode checks fail when only the session mode changes (RED)
- 7249c36 fix(panel): redraw the clock when only the session mode changes
- 40ea02e test(smoke): check the time-up card, portal copy, dev role and kept chat
- bf5c03e test: run the UI smoke tests at the end of npm test

## Task 1 RED / GREEN

RED (panel.js unchanged):
```
✗ paper mode detected when nothing on screen moved — stored paper · clock "time ⏰ — keep going or stop?"
✗ a mode-only session change redraws the clock — clock "time ⏰ — keep going or stop?"
```
GREEN (after the listener fix):
```
✓ paper mode detected when nothing on screen moved — stored paper · clock "paper mode — still stops at the planned end"
✓ a mode-only session change redraws the clock — clock "paper mode — still stops at the planned end"
```

## Results

- smoke-panel: 7 failures at HEAD (77 pass), now 0 failures, 87 pass, exit 0, ALL PASSED. smoke-toolbar still passes.
- `npm test`: exit 0, wall time 30s, 8 "ALL PASSED" lines (up from 6). Far under the 5 minute concern.

## Diagnoses

- D1 checkpoint card: confirmed obsolete. Product posts a `k-timeup` card; checks now cover the card and +5 min.
- D2 paper mode: confirmed real bug (mode-only write ignored by storage.onChanged listener). Fixed.
- D3 portal done copy: confirmed obsolete check. Provenance correction: copy comes from 7f82bc3 (v0.8.13, brand name removed from student strings), not the recent Blackbaud work.
- D4 dev: partly right. Needed the server-granted role fixture, plus two extra causes: simple mode starts with no step (added one), and the offline copy is now "simple mode" (7f82bc3). Role revoked after the checks.
- D5 chat: confirmed intentional (790a3a5, finishWork comment). Check now asserts the thread is kept.

## Deviations from Plan

None. Plan executed as written.

## Known Stubs

None.

## Self-Check: PASSED

All four commits are ancestors of HEAD; three modified files exist.
