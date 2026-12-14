---
phase: quick-261214-ck8
plan: 01
subsystem: coach, blackbaud adapter, portal overlay
tags: [blackbaud, flags, coach-wording, overlay]
requires: []
provides:
  - per-row gradebook flags parsed from AdditionalInfo
  - Blackbaud-only risks and chat statuses (past_due_unconfirmed)
  - neutral "was due <date>" wording in rule reasons, panic notes and the overlay badge
affects: [adapters/blackbaud.js, lib/snapshot.js, lib/ai.js, overlay/coach-overlay.js]
tech-stack:
  added: []
  patterns: [fail-closed whole-line token match, guard on brain-written text]
key-files:
  created: [scripts/test-missing-flags.js]
  modified: [adapters/blackbaud.js, lib/snapshot.js, lib/ai.js, overlay/coach-overlay.js, package.json]
decisions:
  - "Flags come only from Blackbaud: AdditionalInfo whole lines for gradebook rows, missing_ind/late_ind for assignments"
  - "Past-due work Blackbaud has not marked missing is past_due_unconfirmed and reads 'was due <date>'"
  - "lib/priority.js untouched: past-due work still ranks first"
metrics:
  tasks: 3
  files: 6
status: complete
actuals:
  tokens: 40000
  tasks: 3
  commits: 4
plan_head_before: 3686e8b7eadda8fc92a0ea4be5765728b847b2bd
plan_head_after: 89602ef3f2f73319b97a09d18e847c1b81cd6d37
---

# Phase quick-261214-ck8 Plan 01: Only call work missing/late/overdue when Blackbaud flags it Summary

Gradebook flags now come from each row's own AdditionalInfo lines instead of the class-wide `*Total` fields, and the coach, rule reasons, panic notes and portal badge say missing/overdue/late only for Blackbaud-flagged work.

## What changed

- `adapters/blackbaud.js`: new private `gradeRowFlags(additionalInfo)`. Splits on `<br>`, opening/closing `<div>`/`<p>`/`<li>`, then sets a flag only when a whole line equals Missing / Late / Incomplete / Exempt (case-insensitive). Empty, null or non-string input sets nothing. `MissingTotal`/`LateTotal`/`IncompleteTotal`/`ExemptTotal` are no longer read for flags.
- `lib/snapshot.js`: `riskReport` adds a per-assignment risk only for `a.missing` (kind "missing"). `statusOf` returns `past_due_unconfirmed` for any unflagged past-due work (inside or outside the grace window); `FA.isStale` is no longer used there.
- `lib/ai.js`: `slim` no longer sends `overdue`. New `ruleReason` / `blockNote` helpers: missing says "Blackbaud marked this missing...", unflagged past due says "Was due Dec 12. Tick ✓ if it's already in." `guardFlagWords` replaces Claude-written pick reasons and panic notes that say missing/overdue/late for work with neither `a.missing` nor `a.late`.
- `overlay/coach-overlay.js`: `badgeFor` shows red MISSING only for `a.missing`; unflagged past due shows a neutral `fa-badge-dot` "was due <date>" badge. No CSS changes.
- `scripts/test-missing-flags.js` (new, in `npm test`): synthetic fixture (English 10: Literature with 20 rows repeating MissingTotal 1 / LateTotal 2, Chemistry Honors), real `fetchGrades` with a stubbed portal, 10 cases.

## Results

- English: 1 missing, 2 late, 1 incomplete (was 20/20/20). Tardy, Personal, "Late start allowed" notes, empty, null and numeric AdditionalInfo set nothing.
- Wire check: the captured chat POST has risks of kind grade/missing/late only.
- Ranking lock: 2-days-past-due still ranks above due-tomorrow; `git diff 3686e8b -- lib/priority.js bridge deploy manifest.json background.js` is empty.

## Full gate

`PATH="$HOME/Projects/focus-agent/.codex/observation-venv/bin:$PATH" npm test` exits 0. 11 suites (10 at baseline plus test-missing-flags.js): security_tests.py 89/89, then test-panel-boundary, test-background, test-docops, test-google-auth (59/59 executed cases), test-oauth-package (35/35), test-chat-history, test-coach-cache, test-coursework, test-study-intent and test-missing-flags, each ALL PASSED / all green. The smoke scripts (`npm run smoke`) were not run: jsdom is not installed and I did not install it.

Content-script files still load: `node -e` require of schema, blackbaud, priority and snapshot exits 0; `node --check overlay/coach-overlay.js` passes.

## Wording audit (sidepanel/, popup/, content.js, overlay/)

| Location | Verdict |
| --- | --- |
| sidepanel/panel.js `dueLabel` / `shortDue` (~322-335) | keep: say "was due <date>"; "past due" only for `a.missing` with no date |
| sidepanel/panel.js finished-history status (~498) | keep: "missing" only on `a.missing`; otherwise "past due · never ticked complete (comes back on top if the teacher marks it missing)" |
| sidepanel/panel.js avoid card (~591-600, "slipped past its due date untouched") | keep, per the request |
| sidepanel/panel.js Classes card (~3783 `g.flags.missing`) | fixed at source by the adapter change, no code change |
| sidepanel/panel.js `plan.missing` (~848, 879, 2139) | keep: unrelated (missing info in a plan, not assignment flags) |
| overlay/coach-overlay.js `badgeFor` | fixed (Task 3) |
| popup/, content.js | no missing/overdue wording |

## Deviations from Plan

None. Plan executed as written. Test fixtures use real `<br>`/`<div>` tags in AdditionalInfo (the plan's `&lt;br&gt;` was XML escaping of the same text).

## Not verified

- No live Chrome check was run (Ben's windows untouched).
- `npm run smoke` (jsdom) not run.
- The server prompt in bridge/coach_server.py still says "overdue"; the client guard covers it. Rewording needs a deploy, out of scope.

## Note for Ben

The stored snapshot keeps its old flags until the next portal sync. Reload the unpacked extension in chrome://extensions, then refresh the Blackbaud tab once. Then the Classes card should show English with 1 missing (not 20+), "what's overdue?" in the coach should list only Blackbaud-flagged missing work, and the chemistry homeworks should read "was due ...".

## Known Stubs

None.

## Self-Check: PASSED

Files exist (scripts/test-missing-flags.js and the five modified files); commits a7af20e, 96eef30, 6199c51, 89602ef are ancestors of HEAD.

## Orchestrator check on real data (2026-12-14)

Ben's real stored gradebook rows (90 rows, read locally from the 0.9.0 extension storage, not committed) run through the new fetchGrades with a stubbed portal: missing 1 (old way 20), late 2 (old way 20), incomplete 3, exempt 0. The one missing row matches the class's MissingTotal of 1. Across the assignment center, Blackbaud's missing_ind is set on 1 assignment.
Not covered: Ben's own Chrome after reload + Blackbaud refresh, and a live coach call showing the new risks/statuses in the trace.
