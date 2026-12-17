---
phase: quick-261214-uyp
plan: 01
subsystem: sidepanel
tags: [coach, cost, gating, jsdom-test]
requires: []
provides: [autopsy gate, test-autopsy-gate]
affects: [sidepanel/panel.js, sidepanel/panel.html, package.json]
key-files:
  created: [scripts/test-autopsy-gate.js]
  modified: [sidepanel/panel.js, sidepanel/panel.html, package.json]
decisions:
  - "Paid autopsy call runs only when view === you and #patterns-fold is open; lib/ai.js cache untouched"
metrics:
  duration: ~10 min
  completed: 2026-12-14
status: complete
commits: 2
plan_head_before: c241e1344f4ae6095794f9b1b384f8bce369cc3e
plan_head_after: 42eb797
actuals:
  tasks: 2
  commits: 2
---

# Quick 261214-uyp: Autopsy only when Your patterns is open

The paid coach autopsy call now fires only while the You tab is active and the "Your patterns" fold is expanded (on expand, on refresh while open, on returning to the tab with it open). Cached refreshes inside the 60-minute window cost nothing; lib/ai.js is unchanged.

## Commits
- e34ef2d test(panel): failing scenario test (RED)
- 42eb797 fix(panel): gate + id + npm test wiring (GREEN)

## What changed
- `sidepanel/panel.html`: `id="patterns-fold"` on the Your patterns `<details>`.
- `sidepanel/panel.js`: `statsInput` state, top-level `renderPatternInsights`, `loadCoachPatterns` gate; `renderStats` still renders local insights, stat cards and charts every refresh; `showView("you")` and the fold's `toggle` event call the gate.
- `package.json`: `test-autopsy-gate.js` runs after the voice gate.

## Verification
- RED at HEAD: 7 checks failed (5 total requests instead of 2); boot, local render, cache and no-errors checks passed.
- GREEN: `PASS autopsy gate` (17 checks, 2 total autopsy requests); full `npm test` exit 0, ~48 s.

## Deviations from Plan
None - plan executed exactly as written.

## Known Stubs
None.

## Self-Check: PASSED
