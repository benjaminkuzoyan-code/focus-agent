---
phase: quick-261214-ggg
plan: 01
subsystem: sidepanel
tags: [friends-build, boot-crash, regression-test]
requires: []
provides: [friends-build boot regression test, null-safe dev-control access]
affects: [sidepanel/panel.js, package.json, scripts/test-friends-panel.js]
key-files:
  created: [scripts/test-friends-panel.js]
  modified: [sidepanel/panel.js, package.json]
decisions:
  - "Guard only the removed dev controls; student-control writes stay strict so a missing one fails loudly"
status: complete
commits: 3
plan_head_before: c85b61649cf47a9858cf9e6bc714000b8b375f4b
plan_head_after: e76a89fcb8bd94fe457195a4f8004a4e565508f6
actuals:
  tokens: 9000
  tasks: 2
  commits: 3
completed: 2026-12-14
---

# Quick 261214-ggg: Fix friends-build boot crash in the 0.9.0 side panel

The friends build now boots and renders assignment cards. `loadAssignments()` wrote to developer controls that `applyBuildFlag()` had already removed, and that threw a TypeError. A new regression test that boots the shipped friends ZIP in jsdom is wired into `npm test`.

## Commits

- 316026f `test(panel): add friends-build boot regression test (fails until fix)`
- 07099c2 `fix(panel): skip removed dev controls so the friends build boots`
- e76a89f `test(panel): run friends-build boot test in npm test`

## Red (Task 1, at 316026f)

7 FAILED. Exit 1. The dev-control-absent checks were green.

```
✗ startup: no errors or unhandled rejections — TypeError: Cannot set properties of null (setting 'value') at loadAssignments (<anonymous>:174)
✗ startup: cached assignments render — 0 cards
✗ refresh: ↻ completes without errors
✗ refresh: assignments still render — 0 cards (startup 0)
✗ reopen: no errors
✗ reopen: coach settings restored into the controls
✗ reopen: assignments render
```

## Green (Task 2)

`node scripts/test-friends-panel.js` passes every check: 12 cards at startup, 12 after the refresh click, and cards plus the restored settings on reopen. It ends with `PASS friends panel: startup, refresh, settings save and reopen on the shipped build`.

`npm test` exited 0. Its tail:

```
✓ reopen: no errors
✓ reopen: developer controls still absent
✓ reopen: coach settings restored into the controls
✓ reopen: assignments render

PASS friends panel: startup, refresh, settings save and reopen on the shipped build
```

## Guarded spots in sidepanel/panel.js

- `loadAssignments`: mode-select value, nightly-toggle, autopilot-toggle and auto-done-toggle writes now run only if the element exists. A short why-comment explains this.
- Listener registrations now use `$("id")?.addEventListener` for voice-drive, mode-select, dev-toggle, autopilot-toggle, nightly-toggle and auto-done-toggle. Handler bodies are unchanged.
- `applyRoleUI` and `applyBuildFlag` were already null-safe and are untouched.

The unguarded-access grep gate went from 10 at HEAD to 0.

## Smoke before and after

The same 7 pre-existing failures appear in both runs, and no new ones. The failing checks are:

- checkpoint action marks the current step
- checkpoint posted at chunk boundary
- dev toggle flips body.dev + persists
- dev write w/o brain → offline message, nothing faked
- finishing an assignment clears its chat log
- paper mode detected when nothing on screen moved
- worker-ended session → done view

## Notes

- `npm test` now rebuilds `dist/focus-agent-<version>-friends.zip` from the working tree. That is the same output as `npm run package:friends`, and `dist/` is gitignored.
- The test deletes and rebuilds the friends ZIP on every run and prints the ZIP's sha256 in its header. It extracts into a fresh mkdtemp dir.
- The refresh check now requires more than 0 cards. The old test passed it vacuously at 0 === 0.

## Deviations from Plan

None. The plan was executed as written.

## Live check for Ben (not run by the executor)

1. Unzip the rebuilt `dist/focus-agent-0.9.0-friends.zip` into a fresh folder.
2. Load it unpacked in a spare Chrome profile and open the side panel with cached assignments.
3. Confirm the cards show and there is no Developer section.

## Known Stubs

None.

## Self-Check: PASSED

The test file, SUMMARY and all three commits exist (316026f, 07099c2, e76a89f).
